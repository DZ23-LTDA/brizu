import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R64: o primeiro valor de x-forwarded-for quem escreve é a própria pessoa. Lido fora de getClientIp,
 * ela escolhia o IP gravado na auditoria e trocava de balde a cada pedido no limite do blog.
 */
const chaves = vi.hoisted(() => [] as string[]);

vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (opcoes: unknown) => opcoes }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (_nome: string, args: { _key: string }) => {
      chaves.push(args._key);
      return { data: [{ allowed: false, current_count: 61, retry_after: 60 }], error: null };
    },
  },
}));

type Rota = {
  server: { handlers: { GET: (a: { request: Request }) => Promise<Response> } };
};
const rss = (await import("@/routes/api/public/blog/rss.xml")).Route as unknown as Rota;
const sitemap = (await import("@/routes/api/public/blog/sitemap.xml")).Route as unknown as Rota;

beforeEach(() => {
  chaves.length = 0;
  vi.stubEnv("TRUSTED_IP_HEADER", "");
});

describe("IP de quem pede", () => {
  it.each([
    ["blog-rss", rss],
    ["blog-sitemap", sitemap],
  ])("ATAQUE: %s — trocar o cabeçalho não troca de balde", async (nome, rota) => {
    for (const falso of ["198.51.100.1", "198.51.100.2"]) {
      const request = new Request("https://exemplo.invalid", {
        headers: { "x-forwarded-for": `${falso}, 192.0.2.7` },
      });
      expect((await rota.server.handlers.GET({ request })).status).toBe(429);
    }
    expect(chaves).toEqual([`${nome}:192.0.2.7`, `${nome}:192.0.2.7`]);
  });

  it("nenhum outro arquivo de src lê o cabeçalho de IP", () => {
    const leem = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => `src/${f.replaceAll("\\", "/")}`)
      .filter((f) =>
        /["'](x-forwarded-for|x-real-ip|cf-connecting-ip|forwarded)["']/i.test(
          readFileSync(f, "utf8"),
        ),
      );
    expect(leem, "use getClientIp").toEqual(["src/lib/infra/rate-limit.server.ts"]);
  });
});
