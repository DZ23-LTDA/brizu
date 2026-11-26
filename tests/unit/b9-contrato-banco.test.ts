/**
 * Contrato do banco em que o lote B9 se apoia. Se uma migração mudar algum
 * destes pontos, as premissas do agendamento pelo WhatsApp e do webhook da
 * Woovi deixam de valer — e este teste falha antes do deploy.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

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
  const fim = corpo.indexOf("$$;", corpo.indexOf("$$") + 2);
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
    expect(geradores.length).toBeGreaterThan(0);
    for (const g of geradores) expect(g.startsWith("dz23-")).toBe(true);
  });

  it("pix_charges.correlation_id é único (a chave canônica do webhook não é ambígua)", () => {
    expect(SQL).toMatch(
      /CREATE UNIQUE INDEX pix_charges_correlation_idx ON public\.pix_charges USING btree \(correlation_id\)/,
    );
  });
});
