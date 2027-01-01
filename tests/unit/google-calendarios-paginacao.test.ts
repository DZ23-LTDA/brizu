/**
 * listGoogleCalendars segue as páginas do calendarList do Google
 * (nextPageToken). Antes só a primeira página (100) era lida: numa conta com
 * mais calendários graváveis, escolher um da página seguinte respondia
 * INVALID_CALENDAR. Lista incompleta nunca é devolvida.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/infra/secrets.server", () => ({
  decryptSecret: async (v: string | null) => v,
  encryptSecret: async (v: string) => v,
  timingSafeEqualStr: (a: string, b: string) => a === b,
}));

type Linha = Record<string, unknown>;
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));

/*
 * Mock único do Supabase em modo estrito (correção 11): a conexão é lida de
 * `professional_calendar_tokens` pelos filtros reais (profissional + Google).
 * Linhas de outro profissional e de outro provedor, com outros tokens, provam
 * que a listagem usa só a conexão Google do profissional pedido.
 */
const conexaoP1 = (extra: Linha = {}): Linha => ({
  professional_id: "p1",
  provider: "google",
  state: "CONNECTED",
  refresh_token_enc: "cifra",
  access_token: "acesso",
  access_token_enc: null,
  expires_at: new Date(Date.now() + 3600_000).toISOString(),
  ...extra,
});
const vizinhas = (): Linha[] => [
  conexaoP1({ professional_id: "p2", access_token: "acesso-de-p2" }),
  conexaoP1({ provider: "outro", access_token: "acesso-de-outro-provedor" }),
];
let opcoesAtuais: OpcoesSupabaseMock = {};
const montar = (
  linhas: Linha[] = [conexaoP1(), ...vizinhas()],
  opcoes: OpcoesSupabaseMock = {},
) => {
  // o mock lê as opções a cada execução: dá para injetar um erro no meio do
  // fluxo sem recriá-lo (o histórico de chamadas continua inteiro)
  opcoesAtuais = { gravar: true, ...opcoes };
  estado.sb = makeSupabaseMock({ professional_calendar_tokens: linhas }, opcoesAtuais);
};
/** Muda a conexão de p1 no banco (reconexão/desconexão durante a listagem). */
const mudarConexao = (mudanca: Linha | null) => () => {
  const t = estado.sb!.tabelas;
  if (mudanca === null) {
    t.professional_calendar_tokens = t.professional_calendar_tokens!.filter(
      (l) => !(l.professional_id === "p1" && l.provider === "google"),
    );
    return;
  }
  Object.assign(
    t.professional_calendar_tokens!.find(
      (l) => l.professional_id === "p1" && l.provider === "google",
    )!,
    mudanca,
  );
};
const leituras = () => estado.sb!.chamadas.filter((c) => c.operacao === "select").length;

type Pagina = { status?: number; body?: unknown; falha?: Error; antes?: () => void };
let paginas: Pagina[] = [];
let urls: URL[] = [];
let autorizacoes: string[] = [];

beforeEach(() => {
  paginas = [];
  urls = [];
  autorizacoes = [];
  montar();
  vi.stubGlobal("fetch", async (url: URL | string, init?: { headers?: Record<string, string> }) => {
    urls.push(new URL(String(url)));
    autorizacoes.push(String(init?.headers?.Authorization));
    const p = paginas.shift() ?? { body: lista([]) };
    p.antes?.();
    if (p.falha) throw p.falha;
    return new Response(JSON.stringify(p.body ?? {}), { status: p.status ?? 200 });
  });
});

const cal = (id: string, primary = false) => ({ id, summary: `Agenda ${id}`, primary });
const lista = (items: unknown[], nextPageToken?: string) => ({
  kind: "calendar#calendarList",
  items,
  ...(nextPageToken ? { nextPageToken } : {}),
});
const api = () => import("@/lib/quest/google-calendar-api.server");
const listar = async (opcoes?: { estrito?: boolean; conexao?: string }) =>
  (await api()).listGoogleCalendars("p1", opcoes);
const estrito = { estrito: true, conexao: "cifra" };
const erroDe = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  );

describe("listGoogleCalendars: paginação", () => {
  it("segue o nextPageToken até o fim e junta todas as páginas", async () => {
    paginas = [
      { body: lista([cal("a", true), cal("b")], "pg2") },
      { body: lista([cal("c")], "pg3") },
      { body: lista([cal("d")]) },
    ];
    const r = await listar(estrito);
    expect(r.map((c) => c.id)).toEqual(["a", "b", "c", "d"]);
    expect(r[0]).toEqual({ id: "a", name: "Agenda a", primary: true });
    expect(urls).toHaveLength(3);
    expect(urls[0].searchParams.get("pageToken")).toBeNull();
    expect(urls[1].searchParams.get("pageToken")).toBe("pg2");
    expect(urls[2].searchParams.get("pageToken")).toBe("pg3");
    expect(urls.every((u) => u.searchParams.get("minAccessRole") === "writer")).toBe(true);
    expect(urls.every((u) => u.searchParams.get("maxResults") === "250")).toBe(true);
    // só o token da conexão Google de p1 (nunca o de outro profissional/provedor)
    expect(autorizacoes).toEqual(Array(3).fill("Bearer acesso"));
    // estrito: lê a conexão (token) e confere de novo no fim
    expect(leituras()).toBe(2);
    expect(estado.sb!.chamadas[0]!.filtros).toEqual(
      expect.arrayContaining([
        ["eq", "professional_id", "p1"],
        ["eq", "provider", "google"],
      ]),
    );
  });

  it("uma página só (sem nextPageToken): um pedido; conta sem calendários: lista vazia", async () => {
    paginas = [{ body: lista([cal("a")]) }];
    expect((await listar()).map((c) => c.id)).toEqual(["a"]);
    expect(urls).toHaveLength(1);
    // fora do estrito (sem conexão lida antes) não há conferência final
    expect(leituras()).toBe(1);
    paginas = [{ body: { kind: "calendar#calendarList" } }];
    expect(await listar(estrito)).toEqual([]);
  });

  it("bateu no teto de páginas sem chegar ao fim: estrito lança erro temporário", async () => {
    const { CALENDARIOS_MAX_PAGINAS, ErroTemporarioToken } = await api();
    paginas = Array.from({ length: CALENDARIOS_MAX_PAGINAS }, (_, i) => ({
      body: lista([cal(`c${i}`)], `pg${i + 1}`),
    }));
    const erro = await erroDe(listar(estrito));
    expect(erro).toBeInstanceOf(ErroTemporarioToken);
    expect(String((erro as Error).message)).not.toContain("INVALID_CALENDAR");
    expect(urls).toHaveLength(CALENDARIOS_MAX_PAGINAS);
  });

  it("teto fora do estrito: erro genérico, nunca lista pela metade", async () => {
    const { CALENDARIOS_MAX_PAGINAS } = await api();
    paginas = Array.from({ length: CALENDARIOS_MAX_PAGINAS }, (_, i) => ({
      body: lista([cal(`c${i}`)], `pg${i + 1}`),
    }));
    await expect(listar()).rejects.toThrow("ERROR");
  });

  it("401 na primeira ou em qualquer página: TOKEN_EXPIRED", async () => {
    paginas = [{ status: 401 }];
    await expect(listar(estrito)).rejects.toThrow("TOKEN_EXPIRED");
    paginas = [{ body: lista([cal("a")], "pg2") }, { status: 401 }];
    await expect(listar(estrito)).rejects.toThrow("TOKEN_EXPIRED");
  });

  it("outro erro numa página seguinte: estrito lança erro temporário", async () => {
    const { ErroTemporarioToken } = await api();
    paginas = [{ body: lista([cal("a")], "pg2") }, { status: 503 }];
    expect(await erroDe(listar(estrito))).toBeInstanceOf(ErroTemporarioToken);
  });

  it("falha de rede ou prazo numa página: estrito lança erro temporário", async () => {
    const { ErroTemporarioToken } = await api();
    paginas = [
      { body: lista([cal("a")], "pg2") },
      { falha: new DOMException("tempo esgotado", "TimeoutError") },
    ];
    expect(await erroDe(listar(estrito))).toBeInstanceOf(ErroTemporarioToken);
    paginas = [{ falha: new TypeError("fetch failed") }];
    expect(await erroDe(listar(estrito))).toBeInstanceOf(ErroTemporarioToken);
    paginas = [{ falha: new TypeError("fetch failed") }];
    await expect(listar()).rejects.toThrow("ERROR");
  });

  it.each([
    ["sem kind", { items: [cal("a")] }],
    ["items não é lista", { kind: "calendar#calendarList", items: {} }],
    ["item sem id", lista([cal("a"), { summary: "sem id" }])],
    ["corpo nulo", null],
  ])("resposta inválida (%s): erro temporário, não lista parcial", async (_n, body) => {
    const { ErroTemporarioToken } = await api();
    paginas = [{ body }];
    expect(await erroDe(listar(estrito))).toBeInstanceOf(ErroTemporarioToken);
  });

  it.each([
    ["repetido (laço)", "pg2"],
    ["grande demais", "x".repeat(2049)],
  ])("token de página %s: erro temporário em vez de lista parcial", async (_n, token) => {
    const { ErroTemporarioToken } = await api();
    paginas = [{ body: lista([cal("a")], "pg2") }, { body: lista([cal("b")], token) }];
    expect(await erroDe(listar(estrito))).toBeInstanceOf(ErroTemporarioToken);
  });

  it("calendário repetido entre páginas aparece uma vez", async () => {
    paginas = [{ body: lista([cal("a"), cal("b")], "pg2") }, { body: lista([cal("b"), cal("c")]) }];
    expect((await listar()).map((c) => c.id)).toEqual(["a", "b", "c"]);
  });

  it("conexão trocada durante a listagem: erro temporário, não a lista da conta antiga", async () => {
    const { ErroTemporarioToken } = await api();
    // a leitura do token vê a conexão lida; na última página reconectou outra conta
    paginas = [
      { body: lista([cal("a")], "pg2") },
      { body: lista([cal("b")]), antes: mudarConexao({ refresh_token_enc: "outra-conta" }) },
    ];
    expect(await erroDe(listar(estrito))).toBeInstanceOf(ErroTemporarioToken);
  });

  it.each([
    ["Desconectar clicado", { state: "DISCONNECTING" }],
    ["conexão apagada", null],
  ] as const)("%s durante a listagem: erro temporário, nunca a lista", async (_n, mudanca) => {
    const { ErroTemporarioToken } = await api();
    paginas = [{ body: lista([cal("a")]), antes: mudarConexao(mudanca) }];
    const erro = await erroDe(listar(estrito));
    expect(erro).toBeInstanceOf(ErroTemporarioToken);
    expect(String((erro as Error).message)).toContain("conexao_mudou");
  });

  it("erro do banco na conferência final: erro temporário (não confirma a lista)", async () => {
    const { ErroTemporarioToken } = await api();
    paginas = [
      {
        body: lista([cal("a")]),
        // a partir daqui a leitura da conexão falha
        antes: () => {
          opcoesAtuais.erros = {
            "professional_calendar_tokens.select": { message: "banco fora do ar" },
          };
        },
      },
    ];
    expect(await erroDe(listar(estrito))).toBeInstanceOf(ErroTemporarioToken);
    // a leitura do token e a conferência final (que falhou) no mesmo histórico
    expect(leituras()).toBe(2);
  });

  it("sem conexão Google de p1 (só as de outros): TOKEN_EXPIRED sem ir ao Google", async () => {
    montar(vizinhas());
    await expect(listar()).rejects.toThrow("TOKEN_EXPIRED");
    expect(urls).toEqual([]);
  });

  it("cada página tem prazo próprio e há um prazo total da listagem", async () => {
    const { CALENDARIOS_PRAZO_PAGINA_MS, CALENDARIOS_PRAZO_TOTAL_MS } = await api();
    expect(CALENDARIOS_PRAZO_PAGINA_MS).toBeLessThanOrEqual(10_000);
    expect(CALENDARIOS_PRAZO_TOTAL_MS).toBeLessThanOrEqual(30_000);
    const sinais: AbortSignal[] = [];
    vi.stubGlobal("fetch", async (url: URL | string, init?: { signal?: AbortSignal }) => {
      sinais.push(init!.signal!);
      const pg = new URL(String(url)).searchParams.get("pageToken");
      return Response.json(pg ? lista([cal("b")]) : lista([cal("a")], "x"));
    });
    await listar();
    expect(sinais).toHaveLength(2);
    expect(sinais.every((s) => s instanceof AbortSignal && !s.aborted)).toBe(true);
    expect(sinais[0]).not.toBe(sinais[1]);
  });

  it("prazo total esgotado: estrito lança erro temporário (não lista parcial)", async () => {
    const { ErroTemporarioToken, CALENDARIOS_PRAZO_TOTAL_MS } = await api();
    const original = AbortSignal.timeout.bind(AbortSignal);
    // o prazo total já vence; o da página não
    const espiao = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms: number) =>
        ms === CALENDARIOS_PRAZO_TOTAL_MS ? AbortSignal.abort() : original(ms),
      );
    try {
      vi.stubGlobal("fetch", async (_url: URL | string, init?: { signal?: AbortSignal }) => {
        if (init?.signal?.aborted) throw init.signal.reason;
        return Response.json(lista([cal("a")]));
      });
      expect(await erroDe(listar(estrito))).toBeInstanceOf(ErroTemporarioToken);
    } finally {
      espiao.mockRestore();
    }
  });
});
