import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type TableFixtures } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): a projeção pública
 * `blog_public_posts` é lida pelos filtros reais (slug + marca), e o contador
 * é um RPC do cliente de servidor com handler que soma de fato.
 */
const estado = vi.hoisted(() => ({
  publico: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  views: {} as Record<string, number>,
  checkRateLimit: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  get supabase() {
    return estado.publico;
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: (...a: unknown[]) => estado.checkRateLimit(...a),
  getClientIp: () => "127.0.0.1",
}));
import { recordPublicBlogView } from "@/lib/conteudo/blog-views.server";
import { Route } from "../../src/routes/api/public/blog/$slug";

const request = new Request("http://localhost/api/public/blog/qa-published", { method: "POST" });
const postId = "63c29a9a-eae8-440c-8db9-56266a3e3a53";
const outraMarca = "7d1f0c2e-4d5a-4b6c-8d7e-0f1a2b3c4d5e";

function montar(posts: TableFixtures["blog_public_posts"], erroLeitura = false): void {
  estado.publico = makeSupabaseMock(
    { blog_public_posts: posts },
    {
      gravar: true,
      colunas: { blog_public_posts: ["id", "slug", "brand"] },
      erros: erroLeitura ? { "blog_public_posts.select": { message: "synthetic failure" } } : {},
    },
  );
  estado.admin = makeSupabaseMock(
    {},
    {
      gravar: true,
      rpc: {
        increment_blog_view: (a) => {
          const { _post_id } = a as { _post_id: string };
          estado.views[_post_id] = (estado.views[_post_id] ?? 0) + 1;
          return null;
        },
      },
    },
  );
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-test-only");
  vi.stubEnv("SB_SERVICE_ROLE_KEY", "");
  estado.views = {};
  estado.checkRateLimit.mockReset().mockResolvedValue({ allowed: true });
  montar([
    { id: postId, slug: "qa-published", brand: "DZ23_BARBER" },
    { id: outraMarca, slug: "qa-outra-marca", brand: "OUTRA_MARCA" },
  ]);
});
afterEach(() => vi.unstubAllEnvs());

describe("public article view recording", () => {
  it("uses only the public Barber projection and a server RPC after the limiter", async () => {
    await recordPublicBlogView(request, "qa-published");
    expect(estado.publico!.chamadas).toEqual([
      expect.objectContaining({
        tabela: "blog_public_posts",
        operacao: "select",
        filtros: expect.arrayContaining([
          ["eq", "slug", "qa-published"],
          ["eq", "brand", "DZ23_BARBER"],
        ]),
      }),
    ]);
    expect(estado.checkRateLimit).toHaveBeenCalledWith("blog-view:qa-published:127.0.0.1", 1, 1800);
    expect(estado.admin!.chamadasRpc).toEqual([
      { nome: "increment_blog_view", args: { _post_id: postId } },
    ]);
    expect(estado.views).toEqual({ [postId]: 1 });
    // o cliente público nunca grava nem chama RPC privilegiado
    expect(estado.publico!.chamadasRpc).toEqual([]);
  });

  it("post de outra marca (mesmo publicado) não conta", async () => {
    await recordPublicBlogView(request, "qa-outra-marca");
    expect(estado.checkRateLimit).not.toHaveBeenCalled();
    expect(estado.views).toEqual({});
  });

  it.each(["qa-draft", "qa-future"])(
    "slug ausente da projeção pública (%s) não conta",
    async (slug) => {
      // rascunho e agendado ficam fora de blog_public_posts (regra do banco, não do
      // código testado); aqui só se prova que slug fora da projeção não conta
      await recordPublicBlogView(request, slug);
      expect(estado.checkRateLimit).not.toHaveBeenCalled();
      expect(estado.admin!.chamadasRpc).toEqual([]);
    },
  );

  it("does not count concurrent/repeated calls denied by the database limiter", async () => {
    estado.checkRateLimit
      .mockResolvedValueOnce({ allowed: true })
      .mockResolvedValue({ allowed: false });
    await Promise.all([
      recordPublicBlogView(request, "qa-published"),
      recordPublicBlogView(request, "qa-published"),
    ]);
    expect(estado.views).toEqual({ [postId]: 1 });
  });

  it("skips malformed slugs and absent server credentials before any database work", async () => {
    await recordPublicBlogView(request, "../private");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    await recordPublicBlogView(request, "qa-published");
    expect(estado.publico!.chamadas).toEqual([]);
    expect(estado.admin!.chamadasRpc).toEqual([]);
  });

  it("aceita a chave de serviço no nome alternativo SB_SERVICE_ROLE_KEY", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    vi.stubEnv("SB_SERVICE_ROLE_KEY", "synthetic-test-only");
    await recordPublicBlogView(request, "qa-published");
    expect(estado.views).toEqual({ [postId]: 1 });
  });

  it("erro na leitura da projeção: não conta e não consulta o limitador", async () => {
    montar([{ id: postId, slug: "qa-published", brand: "DZ23_BARBER" }], true);
    await recordPublicBlogView(request, "qa-published");
    expect(estado.checkRateLimit).not.toHaveBeenCalled();
    expect(estado.views).toEqual({});
  });

  it("leitura da projeção que LANÇA (falha de rede): a rota devolve 204 e nada conta", async () => {
    estado.publico = {
      from: () => {
        throw new Error("synthetic network failure");
      },
    } as unknown as typeof estado.publico;
    const server = Route.options.server as {
      handlers: {
        POST: (context: { request: Request; params: { slug: string } }) => Promise<Response>;
      };
    };
    const response = await server.handlers.POST({ request, params: { slug: "qa-published" } });
    expect(response.status).toBe(204);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(estado.checkRateLimit).not.toHaveBeenCalled();
    expect(estado.views).toEqual({});
  });

  it("isolates dependency failures from reading and returns an empty response", async () => {
    estado.checkRateLimit.mockRejectedValue(new Error("synthetic failure"));
    const server = Route.options.server as {
      handlers: {
        POST: (context: { request: Request; params: { slug: string } }) => Promise<Response>;
      };
    };
    const response = await server.handlers.POST({ request, params: { slug: "qa-published" } });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(estado.views).toEqual({});
  });
});
