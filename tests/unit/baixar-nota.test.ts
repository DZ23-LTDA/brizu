import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R66, fatia 4: a rota que entrega o arquivo da nota e o lado do navegador. requireApiAuth de verdade; só a borda do
 * Supabase é simulada. Quem pode, o registro e o limite são do banco (tests/sql/entrega-da-nota.sql).
 */
const m = vi.hoisted(() => ({
  resposta: null as unknown,
  chamadas: [] as Array<{ token: string; nome: string; args: unknown }>,
  admin: vi.fn(),
  registro: [] as unknown[],
  sessao: { access_token: "a.b.c" } as { access_token: string } | null,
  daPessoa: vi.fn(),
  salvos: [] as Array<{ conteudo: Blob; nome: string }>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: (k: string) => (k === "SUPABASE_URL" ? "https://p.teste.invalid" : "publica"),
}));
vi.mock("@/lib/infra/logger", () => {
  const anota = (...a: unknown[]) => void m.registro.push(a);
  return { logger: { info: anota, warn: anota, error: anota, debug: anota } };
});
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: m.admin } }));
vi.mock("@supabase/supabase-js", async (orig) => ({
  ...(await orig<typeof import("@supabase/supabase-js")>()),
  createClient: (
    _url: string,
    _chave: string,
    o: { global: { headers: { Authorization: string } } },
  ) => ({
    auth: {
      getClaims: async (t: string) =>
        t === "a.b.c"
          ? { data: { claims: { sub: "u1" } }, error: null }
          : { data: null, error: { message: "não vale" } },
    },
    rpc: async (nome: string, args: unknown) => {
      m.chamadas.push({ token: o.global.headers.Authorization, nome, args });
      return m.resposta;
    },
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: m.sessao } }) },
    rpc: m.daPessoa,
  },
}));
vi.mock("@/lib/comum/salvar-arquivo", () => ({
  salvarArquivo: (conteudo: Blob, nome: string) => void m.salvos.push({ conteudo, nome }),
}));

const { Route } = await import("@/routes/api/notas/$notaId/arquivo");
const { baixarNota, lerMinhasNotas } = await import("@/lib/fiscal/baixar-nota");

const NOTA = "22222222-2222-4222-8222-222222222222";
const post = (
  Route.options as unknown as {
    server: {
      handlers: {
        POST: (c: { request: Request; params: { notaId: string } }) => Promise<Response>;
      };
    };
  }
).server.handlers.POST;
const pedir = (corpo: unknown, o: { nota?: string; token?: string | null } = {}) =>
  post({
    params: { notaId: o.nota ?? NOTA },
    request: new Request("https://brizu.teste.invalid/api/notas/x/arquivo", {
      method: "POST",
      headers: o.token === null ? {} : { Authorization: `Bearer ${o.token ?? "a.b.c"}` },
      body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    }),
  });
const entregar = (r: Record<string, unknown>) =>
  (m.resposta = {
    data: { ok: true, numero: "123", de_teste: false, ...r },
    error: null,
  });
const PDF = Buffer.from("%PDF-1.7 \u00e9").toString("base64");

beforeEach(() => {
  m.chamadas = [];
  m.registro = [];
  m.salvos = [];
  m.sessao = { access_token: "a.b.c" };
  m.admin.mockReset();
  m.daPessoa.mockReset();
  entregar({ conteudo: PDF });
});
afterEach(() => void vi.unstubAllGlobals());

describe("a rota do arquivo da nota", () => {
  it("entrega o PDF como anexo, sem cache, pedindo ao banco com a sessão da pessoa", async () => {
    const r = await pedir({ tipo: "pdf" });
    expect(r.status).toBe(200);
    expect(Object.fromEntries(r.headers)).toMatchObject({
      "content-type": "application/pdf",
      "content-disposition": 'attachment; filename="nota-123.pdf"',
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    });
    expect(Buffer.from(await r.arrayBuffer()).toString("base64")).toBe(PDF);
    expect(m.chamadas).toEqual([
      {
        token: "Bearer a.b.c",
        nome: "brizu_nota_baixar",
        args: { _nota_id: NOTA, _tipo: "pdf" },
      },
    ]);
    expect(m.admin).not.toHaveBeenCalled();
  });

  it("o PDF em linhas, como o banco devolve, sai inteiro", async () => {
    entregar({ conteudo: PDF.replace(/(.{4})/g, "$1\n") });
    const r = await pedir({ tipo: "pdf" });
    expect(Buffer.from(await r.arrayBuffer()).toString("base64")).toBe(PDF);
  });

  it("a nota de teste diz isso no nome; número ausente ou estranho não entra no nome", async () => {
    entregar({ conteudo: "<NFSe>é</NFSe>", de_teste: true });
    const r = await pedir({ tipo: "xml" });
    expect(r.headers.get("content-disposition")).toBe(
      'attachment; filename="nota-123-teste-sem-valor-fiscal.xml"',
    );
    expect(await r.text()).toBe("<NFSe>é</NFSe>");
    for (const numero of [null, '1"; x="', "../1"]) {
      entregar({ conteudo: "<NFSe></NFSe>", numero });
      expect((await pedir({ tipo: "xml" })).headers.get("content-disposition")).toBe(
        'attachment; filename="nota-22222222.xml"',
      );
    }
  });

  it.each([
    ["xml no lugar do PDF", "pdf", Buffer.from("<html>").toString("base64")],
    ["PDF no lugar do XML", "xml", "%PDF-1.7"],
    ["página de erro no lugar do XML", "xml", "<html><body>NFSe</body></html>"],
    ["XML cortado no meio", "xml", "<NFSe><infNFSe>"],
    ["vazio", "xml", ""],
  ])("tipo trocado não sai: %s", async (_n, tipo, conteudo) => {
    entregar({ conteudo });
    const r = await pedir({ tipo });
    expect(r.status).toBe(500);
    expect(await r.json()).toMatchObject({ error: { code: "ARQUIVO_INVALIDO" } });
  });

  it.each([
    ["nao_encontrada", 404],
    ["sem_arquivo", 409],
    ["limite", 429],
    ["motivo_novo", 404],
  ])("o banco disse %s: %i, sem arquivo", async (porque, status) => {
    m.resposta = { data: { ok: false, porque }, error: null };
    const r = await pedir({ tipo: "pdf" });
    expect(r.status).toBe(status);
    expect(r.headers.get("content-disposition")).toBeNull();
  });

  it("sem sessão, com sessão ruim ou pedido torto: não chega ao banco", async () => {
    expect((await pedir({ tipo: "pdf" }, { token: null })).status).toBe(401);
    expect((await pedir({ tipo: "pdf" }, { token: "x.y.z" })).status).toBe(401);
    expect((await pedir({ tipo: "html" })).status).toBe(400);
    expect((await pedir("não é json")).status).toBe(400);
    expect((await pedir({ tipo: "pdf" }, { nota: "1" })).status).toBe(400);
    expect(m.chamadas).toEqual([]);
  });

  it("erro do banco: 503, e só o código vai para o registro", async () => {
    m.resposta = { data: null, error: { code: "57014", message: "detalhe 52998224725" } };
    const r = await pedir({ tipo: "pdf" });
    expect(r.status).toBe(503);
    expect(`${await r.text()}${JSON.stringify(m.registro)}`).not.toContain("52998224725");
  });
});

describe("no navegador", () => {
  it("salva com o nome que o servidor deu e sem o tipo que faria o navegador abrir", async () => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect([url, init.method, init.body]).toEqual([
        `/api/notas/${NOTA}/arquivo`,
        "POST",
        '{"tipo":"pdf"}',
      ]);
      return pedir(init.body);
    });
    expect(await baixarNota(NOTA, "pdf")).toBeNull();
    expect(m.salvos.map((s) => [s.nome, s.conteudo.type])).toEqual([
      ["nota-123.pdf", "application/octet-stream"],
    ]);
  });

  it("cada recusa e a queda da rede viram frase, e nada é salvo", async () => {
    const responde = (status: number) =>
      vi.stubGlobal("fetch", async () => new Response("{}", { status }));
    responde(429);
    expect(await baixarNota(NOTA, "pdf")).toMatch(/Muitos downloads/);
    responde(409);
    expect(await baixarNota(NOTA, "pdf")).toMatch(/ainda não chegou/);
    responde(500);
    expect(await baixarNota(NOTA, "pdf")).toMatch(/Tente de novo/);
    vi.stubGlobal("fetch", async () => Promise.reject(new Error("rede")));
    expect(await baixarNota(NOTA, "pdf")).toMatch(/Tente de novo/);
    m.sessao = null;
    expect(await baixarNota(NOTA, "pdf")).toMatch(/Entre de novo/);
    expect(m.salvos).toEqual([]);
  });

  it("a lista: as notas; vazia para quem não tem direito; nulo só quando a leitura falhou", async () => {
    m.daPessoa.mockResolvedValueOnce({ data: { ok: true, notas: [{ id: NOTA }] }, error: null });
    expect(await lerMinhasNotas()).toEqual([{ id: NOTA }]);
    m.daPessoa.mockResolvedValueOnce({ data: { ok: false, notas: [] }, error: null });
    expect(await lerMinhasNotas()).toEqual([]);
    m.daPessoa.mockResolvedValueOnce({ data: null, error: { code: "x" } });
    expect(await lerMinhasNotas()).toBeNull();
    m.daPessoa.mockRejectedValueOnce(new Error("rede"));
    expect(await lerMinhasNotas()).toBeNull();
  });
});
