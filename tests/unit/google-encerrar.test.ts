/**
 * Limpeza da agenda do Google de quem saiu da equipe (R64-G, migração 20261124003390), por comportamento: a rotina de
 * verdade contra uma agenda simulada, que guarda os eventos e responde como a API do Google.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const FICHA = "11111111-1111-4111-8111-111111111111";
const SAIU_EM = "2026-12-20T12:00:00.000Z";
const AMANHA_DA_SAIDA = "2026-12-21T12:00:00.000Z";
const ANTES_DA_SAIDA = "2026-12-01T12:00:00.000Z";

type Evento = {
  id: string;
  summary: string;
  description: string;
  marca: string | null;
  comeca: string;
  apagado?: boolean;
  diaInteiro?: boolean;
};
const m = vi.hoisted(() => ({
  fila: [] as Record<string, unknown>[],
  destino: "revogar" as string | null,
  baixas: [] as Record<string, unknown>[],
  situacao: {},
  erroDaFila: null as { message: string } | null,
  /** ids que o banco conhece, com baixa pelo _feitos */
  conhecidos: [] as string[],
  /** contatos de clientes que faltam apagar, com baixa pelo _feitos */
  contatos: [] as string[],
  avisos: [] as unknown[],
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      if (nome === "brizu_situacao_encerramento_google")
        return { maybeSingle: async () => ({ data: m.situacao, error: null }) };
      if (nome === "brizu_reservar_encerramento_google")
        return Promise.resolve({ data: m.erroDaFila ? null : m.fila, error: m.erroDaFila });
      if (nome === "brizu_eventos_do_encerramento_google") {
        m.conhecidos = m.conhecidos.filter((id) => !(args._feitos as string[]).includes(id));
        return Promise.resolve({ data: m.conhecidos.slice(0, 50), error: null });
      }
      if (nome === "brizu_contatos_do_encerramento_google") {
        m.contatos = m.contatos.filter((id) => !(args._feitos as string[]).includes(id));
        return Promise.resolve({ data: m.contatos.slice(0, 2), error: null });
      }
      if (nome === "brizu_destino_da_chave_google")
        return Promise.resolve({ data: m.destino, error: null });
      if (nome !== "brizu_concluir_encerramento_google") throw new Error(`rpc inesperada: ${nome}`);
      m.baixas.push(args);
      return Promise.resolve({ data: true, error: null });
    },
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: {
    info: (...a: unknown[]) => m.avisos.push(a),
    warn: (...a: unknown[]) => m.avisos.push(a),
    error: (...a: unknown[]) => m.avisos.push(a),
  },
}));
vi.mock("@/lib/infra/secrets.server", () => ({
  decryptSecret: async (v: string | null) => (v?.startsWith("enc-") ? v.slice(4) : null),
}));
vi.mock("@/lib/config/ambiente.server", () => ({ lerAmbiente: () => "configurado" }));

const { encerrarConexoesDoGoogle } = await import("@/lib/google/google-encerrar.server");

let agenda: Evento[];
let chamadas: string[];
/** força a resposta de uma chamada: "METODO trecho-da-url" -> status */
let falhas: Record<string, { status: number; corpo?: unknown }>;

const inicio = (e: Evento) =>
  e.diaInteiro ? { date: e.comeca.slice(0, 10) } : { dateTime: e.comeca };

function google(entrada: string | URL | Request, init?: RequestInit): Response {
  const url = new URL(String(entrada));
  const metodo = init?.method ?? "GET";
  chamadas.push(`${metodo} ${url.pathname}`);
  for (const [chave, r] of Object.entries(falhas)) {
    const [metodoDaFalha, trecho] = chave.split(" ");
    if (metodo === metodoDaFalha && url.pathname.includes(trecho!))
      return Response.json(r.corpo ?? {}, { status: r.status });
  }
  if (url.pathname === "/token") return Response.json({ access_token: "novo" });
  if (url.pathname === "/revoke" || url.pathname.endsWith("/channels/stop"))
    return new Response(null, { status: 200 });
  if (url.hostname === "people.googleapis.com") return Response.json({});
  const id = /\/events\/(.+)$/.exec(url.pathname)?.[1];
  if (!id) {
    const [, ficha] = url.searchParams.get("privateExtendedProperty")!.split("=");
    const achados = agenda.filter((e) => !e.apagado && e.marca === ficha);
    return Response.json({
      items: achados
        .slice(0, Number(url.searchParams.get("maxResults")))
        .map((e) => ({ id: e.id, start: inicio(e) })),
    });
  }
  const evento = agenda.find((e) => e.id === id && !e.apagado);
  if (!evento) return new Response(null, { status: 410 });
  if (metodo === "DELETE") {
    evento.apagado = true;
    return new Response(null, { status: 204 });
  }
  const corpo = JSON.parse(String(init!.body));
  evento.summary = corpo.summary;
  evento.description = corpo.description;
  evento.marca = corpo.extendedProperties?.private.brizu_profissional ?? evento.marca;
  return Response.json({ id, start: inicio(evento) });
}

const conexao = (extra: Record<string, unknown> = {}) => ({
  id: "enc1",
  reserva: "res1",
  professional_id: FICHA,
  calendar_id: "primary",
  refresh_token_enc: "enc-longa",
  access_token_enc: "enc-curta",
  access_expira_em: null,
  canal_id: null,
  canal_recurso: null,
  criado_em: SAIU_EM,
  so_contatos: false,
  ...extra,
});
const deCliente = (id: string, comeca: string, marca: string | null = FICHA): Evento => ({
  id,
  summary: "Corte — Maria Souza",
  description: "Tel: +5511999990000\nalérgica",
  marca,
  comeca,
});

beforeEach(() => {
  Object.assign(m, { fila: [conexao()], destino: "revogar", baixas: [], avisos: [] });
  m.conhecidos = [];
  m.contatos = [];
  m.erroDaFila = null;
  agenda = [
    deCliente("passado", ANTES_DA_SAIDA),
    deCliente("futuro", AMANHA_DA_SAIDA),
    { ...deCliente("dentista", AMANHA_DA_SAIDA, null), summary: "Dentista", description: "dela" },
    deCliente("colega", AMANHA_DA_SAIDA, "ficha-de-outra-pessoa"),
  ];
  chamadas = [];
  falhas = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (u: string, i?: RequestInit) => google(u, i)),
  );
});
const evento = (id: string) => agenda.find((e) => e.id === id)!;
const resultado = () => m.baixas.map((b) => [b._resultado, b._erro]);

describe("limpeza do Google de quem saiu da equipe", () => {
  it("ATAQUE: nome, telefone e observações dos clientes não ficam na agenda dela", async () => {
    await expect(encerrarConexoesDoGoogle()).resolves.toMatchObject({ encerradas: 1 });
    expect(evento("passado")).toMatchObject({ summary: "Atendimento", description: "" });
    expect(evento("passado").apagado).toBeUndefined();
    // o apagado também perde o texto: a lixeira do Google ainda mostra o evento
    expect(evento("futuro")).toMatchObject({
      summary: "Atendimento",
      description: "",
      apagado: true,
    });
    expect(resultado()).toEqual([["encerrado", undefined]]);
  });

  it("compromisso pessoal e evento de outra ficha na mesma agenda não são tocados", async () => {
    const antes = structuredClone([evento("dentista"), evento("colega")]);
    await encerrarConexoesDoGoogle();
    expect([evento("dentista"), evento("colega")]).toEqual(antes);
  });

  it("ATAQUE: evento criado antes de existir a marca da ficha também perde os dados", async () => {
    agenda = [
      deCliente("antigo", ANTES_DA_SAIDA, null),
      deCliente("antigo-futuro", AMANHA_DA_SAIDA, null),
      { ...deCliente("dentista", AMANHA_DA_SAIDA, null), summary: "Dentista" },
    ];
    m.conhecidos = ["antigo", "antigo-futuro", "ja-apagado-por-ela"];
    await encerrarConexoesDoGoogle();
    expect(evento("antigo")).toMatchObject({ summary: "Atendimento", description: "" });
    expect(evento("antigo-futuro")).toMatchObject({ summary: "Atendimento", apagado: true });
    expect(evento("dentista").summary).toBe("Dentista");
    expect(m.conhecidos).toEqual([]);
    expect(resultado()).toEqual([["encerrado", undefined]]);
  });

  it("evento futuro que ela mudou para o dia inteiro também sai", async () => {
    agenda = [{ ...deCliente("futuro", AMANHA_DA_SAIDA), diaInteiro: true }];
    await encerrarConexoesDoGoogle();
    expect(evento("futuro").apagado).toBe(true);
  });

  it("dia inteiro seguinte à saída, em agenda de fuso atrás do UTC, não parece passado", async () => {
    m.fila = [conexao({ criado_em: "2026-12-21T07:00:00.000Z" })];
    agenda = [
      { ...deCliente("amanha-dela", "2026-12-21T00:00:00.000Z"), diaInteiro: true },
      { ...deCliente("anteontem-dela", "2026-12-19T00:00:00.000Z"), diaInteiro: true },
    ];
    await encerrarConexoesDoGoogle();
    expect(evento("amanha-dela").apagado).toBe(true);
    expect(evento("anteontem-dela")).toMatchObject({ summary: "Atendimento", description: "" });
    expect(evento("anteontem-dela").apagado).toBeUndefined();
  });

  it("evento que o Google lista mas diz que não existe: não repete a página, e a fila guarda o motivo", async () => {
    falhas = { "PATCH /events/passado": { status: 404 } };
    agenda = [deCliente("passado", ANTES_DA_SAIDA)];
    await encerrarConexoesDoGoogle();
    expect(resultado()).toEqual([["repetir", "agenda_sem_avanco"]]);
  });

  it("ATAQUE: tirou os dados mas o Google não apagou — a rodada seguinte ainda acha o evento futuro", async () => {
    agenda = [deCliente("futuro", AMANHA_DA_SAIDA)];
    falhas = { "DELETE /events/futuro": { status: 503 } };
    await encerrarConexoesDoGoogle();
    expect(resultado()).toEqual([["repetir", "agenda_503"]]);
    expect(evento("futuro")).toMatchObject({ summary: "Atendimento", description: "" });
    falhas = {};
    m.fila = [conexao()];
    await encerrarConexoesDoGoogle();
    expect(evento("futuro").apagado).toBe(true);
    expect(resultado().at(-1)).toEqual(["encerrado", undefined]);
  });

  it("só revoga depois de limpar", async () => {
    await encerrarConexoesDoGoogle();
    expect(chamadas.at(-1)).toBe("POST /revoke");
    expect(chamadas.filter((c) => c === "POST /revoke")).toHaveLength(1);
  });

  it("mais eventos do que cabem numa página: limpa todos", async () => {
    agenda = Array.from({ length: 120 }, (_, i) => deCliente(`e${i}`, ANTES_DA_SAIDA));
    await encerrarConexoesDoGoogle();
    expect(agenda.filter((e) => e.summary !== "Atendimento")).toEqual([]);
  });

  it.each([
    ["descartar", "encerrado"],
    ["guardar", "guardar"],
  ])("destino %s: não revoga a conta", async (destino, baixa) => {
    m.destino = destino;
    await encerrarConexoesDoGoogle();
    expect(chamadas).not.toContain("POST /revoke");
    expect(resultado()).toEqual([[baixa, undefined]]);
  });

  it.each([
    ["a agenda caiu no meio", "PATCH futuro", 503, "agenda_503"],
    ["a agenda recusou", "GET /events", 403, "agenda_403"],
    ["o Google não confirmou a revogação", "POST /revoke", 500, "revogar"],
    ["a renovação da chave falhou", "POST /token", 500, "renovar_500"],
  ])("ATAQUE: %s — nunca dá por encerrado", async (_nome, onde, status, erro) => {
    falhas = { [onde]: { status } };
    await expect(encerrarConexoesDoGoogle()).resolves.toMatchObject({ encerradas: 0 });
    expect(resultado()).toEqual([["repetir", erro]]);
  });

  it("ATAQUE: a pessoa retirou o acesso antes — não diz que limpou, e a pendência fica registrada", async () => {
    falhas = { "POST /token": { status: 400, corpo: { error: "invalid_grant" } } };
    await expect(encerrarConexoesDoGoogle()).resolves.toMatchObject({ encerradas: 0 });
    expect(resultado()).toEqual([["sem_acesso", undefined]]);
    expect(JSON.stringify(m.avisos)).toContain("eventos antigos ficaram como estavam");
  });

  it("chave que não abre é problema do servidor: guarda e tenta de novo", async () => {
    m.fila = [conexao({ refresh_token_enc: "ilegivel" })];
    await encerrarConexoesDoGoogle();
    expect(resultado()).toEqual([["repetir", "chave_ilegivel"]]);
    expect(chamadas).toEqual([]);
  });

  it("ATAQUE: os contatos dos clientes não ficam no Google de quem deixou de ser a dona", async () => {
    m.contatos = ["people/a", "people/b", "people/c"];
    await encerrarConexoesDoGoogle();
    expect(m.contatos).toEqual([]);
    const contatos = chamadas.filter((c) => c.includes(":deleteContact"));
    expect(contatos).toHaveLength(3);
    // só depois a chave é devolvida
    expect(chamadas.at(-1)).toBe("POST /revoke");
    expect(m.baixas[0]!._resultado).toBe("encerrado");
  });

  it("ATAQUE: o Google recusa um contato: a chave fica, o que já saiu tem baixa e o resto volta", async () => {
    m.contatos = ["people/a", "people/b", "people/c"];
    falhas = { "DELETE people/b": { status: 403 } };
    await encerrarConexoesDoGoogle();
    expect(m.contatos).toEqual(["people/b", "people/c"]);
    expect(chamadas).not.toContain("POST /revoke");
    expect(m.baixas[0]).toMatchObject({ _resultado: "repetir", _erro: "contato_403" });
  });

  it("reconectou a mesma conta sem ser a dona: saem os contatos, os eventos dela não são tocados", async () => {
    m.fila = [conexao({ so_contatos: true, canal_id: "canal" })];
    m.contatos = ["people/a"];
    const antes = structuredClone(agenda);
    await encerrarConexoesDoGoogle();
    expect(agenda).toEqual(antes);
    expect(
      chamadas.filter(
        (c) => !c.includes("people/") && !c.includes("/token") && !c.includes("/revoke"),
      ),
    ).toEqual([]);
    expect(m.contatos).toEqual([]);
  });

  it("uma conexão com problema não impede a seguinte", async () => {
    m.fila = [conexao({ refresh_token_enc: "ilegivel" }), conexao({ id: "enc2" })];
    await expect(encerrarConexoesDoGoogle()).resolves.toMatchObject({ encerradas: 1 });
  });

  it("ATAQUE: ligada antes de existir quem apaga os contatos — não toca no Google e diz o motivo", async () => {
    m.erroDaFila = { message: "falta_quem_apaga_os_contatos" };
    await expect(encerrarConexoesDoGoogle()).rejects.toThrow("falta_quem_apaga_os_contatos");
    m.erroDaFila = { message: "detalhe interno" };
    await expect(encerrarConexoesDoGoogle()).rejects.toThrow("google_encerrar_fila_nao_lida");
    expect(chamadas).toEqual([]);
  });

  it("o log não leva nome, telefone, id de evento nem chave", async () => {
    await encerrarConexoesDoGoogle();
    expect(JSON.stringify(m.avisos)).not.toMatch(/Maria|99999|passado|futuro|longa|curta/);
  });
});

it("a rotina agendada é a mesma na migração, na trava do deploy e no roteiro", () => {
  const mig = readFileSync(
    "supabase/migrations/20261124003390_brizu_saida_da_equipe_corta_google.sql",
    "utf8",
  );
  const i = mig.indexOf("'brizu-encerrar-google',\n    '*/10 * * * *',\n    $job$");
  expect(i).toBeGreaterThan(0);
  const a = mig.indexOf("$job$", i) + 5;
  const comando = mig.slice(a, mig.indexOf("$job$", a));
  expect(comando).toContain("/api/public/hooks/google-encerrar");
  const md5 = createHash("md5").update(comando).digest("hex");
  expect(readFileSync("supabase/verificacoes/deploy-rotinas-agendadas.sql", "utf8")).toContain(
    `('brizu-encerrar-google', '*/10 * * * *', '${md5}')`,
  );
  expect(readFileSync("docs/deploy/roteiro-de-deploy.md", "utf8")).toContain(
    "select public.brizu_agendar_encerramento_google();",
  );
});
