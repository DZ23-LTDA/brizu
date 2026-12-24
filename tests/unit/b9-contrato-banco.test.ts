/**
 * Contrato do banco em que o lote B9 se apoia. Se uma migração mudar algum
 * destes pontos, as premissas do agendamento pelo WhatsApp e do webhook da
 * Woovi deixam de valer — e este teste falha antes do deploy.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { soComandos, valorDoLiteral } from "../support/sql-sem-comentarios";

const PASTA = join(process.cwd(), "supabase", "migrations");
const SQL = readdirSync(PASTA)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(join(PASTA, f), "utf8"))
  .join("\n");

/** Corpo da ÚLTIMA definição da função (a que vale depois de todas as migrações). */
function ultimaFuncao(nome: string): string {
  const re = new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${nome}\\(`, "g");
  let inicio = -1;
  for (const m of SQL.matchAll(re)) inicio = m.index!;
  expect(inicio, `função ${nome}`).toBeGreaterThanOrEqual(0);
  const corpo = SQL.slice(inicio);
  // delimitador de abertura ($$ ou $tag$) e o MESMO no fechamento
  const abre = /\$(\w*)\$/.exec(corpo);
  expect(abre, `abertura da função ${nome}`).not.toBeNull();
  const tag = abre![0];
  const fim = corpo.indexOf(`${tag};`, abre!.index + tag.length);
  // sem o fim da função, as asserções valeriam para o resto do arquivo
  expect(fim, `fim da função ${nome}`).toBeGreaterThan(0);
  return corpo.slice(0, fim);
}

describe("contrato do banco usado pelo B9", () => {
  it("o trigger de appointments emite APPOINTMENT_CREATED em todo INSERT, sem filtrar origem", () => {
    expect(SQL).toMatch(
      /CREATE TRIGGER trg_appointment_event AFTER INSERT OR UPDATE ON public\.appointments FOR EACH ROW EXECUTE FUNCTION public\.emit_appointment_event\(\)/,
    );
    const f = ultimaFuncao("emit_appointment_event");
    expect(f).toMatch(/IF TG_OP = 'INSERT' THEN\s+ev_type := 'APPOINTMENT_CREATED';/);
    // grava os três canais no outbox
    for (const canal of ["realtime", "google_sync", "push"]) {
      expect(f).toContain(`'${canal}'`);
    }
  });

  it("a RPC emit_domain_event grava SEMPRE os três canais (por isso o WhatsApp não a usa)", () => {
    const f = ultimaFuncao("emit_domain_event");
    expect(f).toMatch(/'realtime', 'PENDING'/);
    expect(f).toMatch(/'google_sync', 'PENDING'/);
    expect(f).toMatch(/'push', 'PENDING'/);
  });

  it("domain_events não tem trigger: gravar nela direto não gera outbox", () => {
    expect(SQL).not.toMatch(/CREATE TRIGGER \w+ [^;]*ON public\.domain_events/i);
  });

  it("um WHATSAPP_BOOKING_CREATED por agendamento: índice único sempre criado", () => {
    // duplicatas antigas vão para o arquivo antes; o índice não fica condicional
    expect(SQL).toMatch(/INSERT INTO public\.domain_events_arquivo_b9/);
    expect(SQL).not.toMatch(/índice único não criado/);
    // outbox_events.event_id é ON DELETE CASCADE: as entradas dos duplicados
    // são arquivadas antes de o evento sair
    expect(SQL).toMatch(/INSERT INTO public\.outbox_events_arquivo_b9/);
    expect(SQL).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS domain_events_whatsapp_booking_created_uniq\s+ON public\.domain_events \(aggregate_id, event_type\)\s+WHERE event_type = 'WHATSAPP_BOOKING_CREATED'/,
    );
  });

  it("todo correlationID de Pix criado pelo Brizu começa com dz23- (o webhook depende disso)", () => {
    // o webhook responde 200 a cobrança não encontrada FORA desse padrão; se
    // surgir outro jeito de criar Pix, ele precisa usar o mesmo prefixo
    // todo o src: a regra é de pagamento, nenhum ponto de criação pode escapar
    const raiz = join(process.cwd(), "src");
    const arquivos: string[] = [];
    const andar = (d: string) => {
      for (const n of readdirSync(d, { withFileTypes: true })) {
        const c = join(d, n.name);
        if (n.isDirectory()) andar(c);
        else if (/\.tsx?$/.test(n.name)) arquivos.push(c);
      }
    };
    andar(raiz);
    const geradores = arquivos.flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/const correlationID = `([^`]*)`/g)].map((m) => m[1]!),
    );
    // desde que a Woovi saiu (só Stripe) o Brizu não cria Pix próprio: zero
    // geradores é válido; se um voltar a existir, a regra do prefixo vale
    for (const g of geradores) expect(g.startsWith("dz23-")).toBe(true);
  });

  it("book_appointment_whatsapp existe, só service_role executa, e o núcleo a chama", () => {
    // a chamada usa conversão de tipo (a função não está nos tipos gerados), e o
    // contrato automático de RPCs só reconhece .rpc("nome"): este teste cobre
    expect(SQL).toMatch(/CREATE OR REPLACE FUNCTION public\.book_appointment_whatsapp\(/);
    expect(SQL).toMatch(
      /REVOKE ALL ON FUNCTION public\.book_appointment_whatsapp\([^)]*\)\s+FROM PUBLIC, anon, authenticated;/,
    );
    expect(SQL).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.book_appointment_whatsapp\([^)]*\)\s+TO service_role;/,
    );
    // reserva e marcador na mesma função: chama a guest e grava o marcador
    const f = ultimaFuncao("book_appointment_whatsapp");
    expect(f).toContain("FROM public.book_appointment_guest(");
    expect(f).toMatch(/INSERT INTO public\.domain_events/);
    expect(f).toMatch(/ON CONFLICT \(aggregate_id, event_type\)/);
    const nucleo = readFileSync(
      join(process.cwd(), "src", "lib", "realtime", "booking-core.server.ts"),
      "utf8",
    );
    expect(nucleo).toContain('"book_appointment_whatsapp"');
  });

  it("vestígio do formato antigo do WhatsApp PARA a migração (sem reconciliar por prefixo)", () => {
    // a chave sozinha não prova a origem (outro canal pode usar o prefixo wa-):
    // a migração falha fechada e pede revisão humana, em vez de adivinhar
    const ini = SQL.indexOf("DO $trava$");
    expect(ini).toBeGreaterThan(0);
    const bloco = SQL.slice(ini, SQL.indexOf("$trava$;", ini + 10));
    // só na primeira aplicação, antes de a função existir
    expect(bloco).toContain("to_regproc('public.book_appointment_whatsapp') IS NOT NULL");
    expect(SQL.indexOf("DO $trava$")).toBeLessThan(
      SQL.lastIndexOf("CREATE OR REPLACE FUNCTION public.book_appointment_whatsapp("),
    );
    expect(bloco).toContain(String.raw`key ~ '^wa-.+-\d{4}-\d{2}-\d{2}-\d{2}:\d{2}$'`);
    expect(bloco).toContain("'WHATSAPP_BOOKING_REQUESTED'::public.domain_event_type");
    expect(bloco).toContain("RAISE EXCEPTION");
    // e nenhuma reconciliação automática que copie a conversa a partir da chave
    expect(SQL).not.toContain("reconciliacao_chave_legada");
  });

  it("o índice da checagem durável tem espera de lock limitada (e restaurada)", () => {
    // só comandos de verdade (comentário e miolo de string viram espaço, nas mesmas posições): o SET é o
    // comando logo antes do índice e o RESET vem depois dele; o valor é o literal do próprio SET
    const original = readFileSync(
      join(PASTA, "20261124001450_brizu_reserva_whatsapp_atomica.sql"),
      "utf8",
    );
    const codigo = soComandos(original);
    const i = codigo.indexOf(
      "CREATE INDEX IF NOT EXISTS domain_events_whatsapp_origem_conversa_idx",
    );
    expect(i).toBeGreaterThan(0);
    const set = /SET\s+lock_timeout\s*=\s*'\s*'\s*;\s*$/i.exec(codigo.slice(0, i));
    expect(set).not.toBeNull();
    expect(valorDoLiteral(original, codigo, "lock_timeout", set?.index ?? 0, i)).toBe("5s");
    expect(codigo.slice(i)).toMatch(/^[^;]*;\s*RESET\s+lock_timeout\s*;/i);
  });

  it("os nomes que o núcleo envia existem na assinatura de book_appointment_whatsapp", () => {
    // a chamada usa conversão de tipo: um nome renomeado na migração só
    // falharia em produção (PGRST202). Aqui o nome de cada argumento é conferido.
    const ini = SQL.lastIndexOf("CREATE OR REPLACE FUNCTION public.book_appointment_whatsapp(");
    const assinatura = SQL.slice(ini, SQL.indexOf(")\n RETURNS", ini));
    const nomesSql = new Set(
      [...assinatura.matchAll(/\b(_[a-z_]+)\s+(?:uuid|text|timestamp)/g)].map((m) => m[1]),
    );
    const nucleo = readFileSync(
      join(process.cwd(), "src", "lib", "realtime", "booking-core.server.ts"),
      "utf8",
    );
    // argumentos da reserva de convidado (rpcParams) + os três da RPC nova
    const iniGuest = nucleo.indexOf("const paramsConvidado");
    expect(iniGuest).toBeGreaterThan(0);
    const blocoGuest = nucleo.slice(iniGuest, nucleo.indexOf("};", iniGuest));
    const enviados = new Set([
      ...[...blocoGuest.matchAll(/\b(_[a-z_]+):/g)].map((m) => m[1]),
      ...[...nucleo.matchAll(/\b(_conversation_id|_correlation_id|_request_id):/g)].map(
        (m) => m[1],
      ),
    ]);
    expect(enviados.size).toBeGreaterThanOrEqual(13);
    for (const nome of enviados) expect(nomesSql, `parâmetro ${nome}`).toContain(nome);
  });

  it("pix_charges.correlation_id é único (a chave canônica do webhook não é ambígua)", () => {
    expect(SQL).toMatch(
      /CREATE UNIQUE INDEX pix_charges_correlation_idx ON public\.pix_charges USING btree \(correlation_id\)/,
    );
  });
});
