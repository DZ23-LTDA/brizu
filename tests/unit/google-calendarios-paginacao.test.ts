/**
 * listGoogleCalendars segue as páginas do calendarList do Google
 * (nextPageToken). Antes só a primeira página (100) era lida: numa conta com
 * mais calendários graváveis, escolher um da página seguinte respondia
 * INVALID_CALENDAR. Lista incompleta nunca é devolvida.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/quest/secrets.server", () => ({
  decryptSecret: async (v: string | null) => v,
  encryptSecret: async (v: string) => v,
  timingSafeEqualStr: (a: string, b: string) => a === b,
}));

const conexao = vi.hoisted(() => ({ leituras: 0, trocaNaLeitura: 0 }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = q.eq = () => q;
      q.maybeSingle = async () => {
        conexao.leituras++;
        const trocou = conexao.trocaNaLeitura > 0 && conexao.leituras >= conexao.trocaNaLeitura;
        return {
          data: {
            professional_id: "p1",
            provider: "google",
            state: "CONNECTED",
            refresh_token_enc: trocou ? "outra-conta" : "cifra",
            access_token: "acesso",
            access_token_enc: null,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
          error: null,
        };
      };
      return q;
    },
  },
}));

type Pagina = { status?: number; body?: unknown; falha?: Error };
let paginas: Pagina[] = [];
let urls: URL[] = [];

beforeEach(() => {
  paginas = [];
  urls = [];
  conexao.leituras = 0;
  conexao.trocaNaLeitura = 0;
  vi.stubGlobal("fetch", async (url: URL | string) => {
    urls.push(new URL(String(url)));
    const p = paginas.shift() ?? { body: lista([]) };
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
  });

  it("uma página só (sem nextPageToken): um pedido; conta sem calendários: lista vazia", async () => {
    paginas = [{ body: lista([cal("a")]) }];
    expect((await listar()).map((c) => c.id)).toEqual(["a"]);
    expect(urls).toHaveLength(1);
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
    // 1ª leitura (token) vê a conexão lida; a conferência final vê outra conta
    conexao.trocaNaLeitura = 2;
    paginas = [{ body: lista([cal("a")], "pg2") }, { body: lista([cal("b")]) }];
    expect(await erroDe(listar(estrito))).toBeInstanceOf(ErroTemporarioToken);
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
