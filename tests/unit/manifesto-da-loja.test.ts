import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ICONES_DO_BRIZU,
  escolherManifesto,
  manifestoDaLoja,
  type RotaCasada,
} from "@/lib/infra/manifesto-da-loja";

/*
 * R086: manifesto do PWA por loja. Quem instala a partir da página da loja recebe o app
 * DAQUELA loja, sem atalho para o diretório; /admin e /app nunca herdam o da loja.
 */

const leitura = vi.hoisted(() => ({ ler: vi.fn(), limite: vi.fn() }));
vi.mock("@/lib/loja/barber-catalog.server", () => ({
  lerIdentidadeDaLojaPublicada: (slug: string) => leitura.ler(slug),
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: (...a: unknown[]) => leitura.limite(...a),
  getClientIp: () => "203.0.113.9",
  tooManyRequests: (s: number) =>
    new Response("muitos", { status: 429, headers: { "retry-after": String(s) } }),
}));

const loja = (
  routeId: string,
  params: Record<string, string>,
  status = "success",
  loaderData: unknown = { nome: "Salão da Ana" },
): RotaCasada => ({ routeId, params, status, loaderData });
const RAIZ = loja("__root__", {});

describe("qual manifesto vale para a tela", () => {
  it("página da loja carregada: o manifesto dela", () => {
    expect(
      escolherManifesto("/salao-da-ana", [RAIZ, loja("/$slug", { slug: "salao-da-ana" })]),
    ).toEqual({
      area: "site",
      href: "/api/public/manifesto-loja/salao-da-ana",
    });
    expect(
      escolherManifesto("/agendar/salao-da-ana", [
        RAIZ,
        loja("/agendar/$shopSlug", { shopSlug: "salao-da-ana" }),
      ]).href,
    ).toBe("/api/public/manifesto-loja/salao-da-ana");
  });

  it("/agendar de loja que não existe (loader sem nome): manifesto do site", () => {
    for (const loaderData of [{ nome: null }, { nome: "  " }, null, undefined])
      expect(
        escolherManifesto("/agendar/nao-existe", [
          RAIZ,
          {
            routeId: "/agendar/$shopSlug",
            params: { shopSlug: "nao-existe" },
            status: "success",
            loaderData,
          },
        ]).href,
      ).toBe("/manifest-site.json");
  });

  it("404 da vitrine, carregando ou slug fora do formato: manifesto do site", () => {
    for (const status of ["notFound", "pending", "error"])
      expect(escolherManifesto("/x", [RAIZ, loja("/$slug", { slug: "x" }, status)]).href).toBe(
        "/manifest-site.json",
      );
    expect(escolherManifesto("/x", [loja("/$slug", { slug: "../admin" })]).href).toBe(
      "/manifest-site.json",
    );
    expect(escolherManifesto("/planos", [RAIZ, loja("/planos", {})]).href).toBe(
      "/manifest-site.json",
    );
  });

  it("/admin e /app sempre com o da área, mesmo com uma rota de loja na lista", () => {
    const comLoja = [RAIZ, loja("/$slug", { slug: "salao-da-ana" })];
    expect(escolherManifesto("/admin", comLoja)).toEqual({
      area: "admin",
      href: "/manifest-admin.json",
    });
    expect(escolherManifesto("/admin/agenda", comLoja).href).toBe("/manifest-admin.json");
    expect(escolherManifesto("/app/fidelidade", comLoja)).toEqual({
      area: "app",
      href: "/manifest-app.json",
    });
    // prefixo parecido não é a área
    expect(escolherManifesto("/aplicativo", [RAIZ]).href).toBe("/manifest-site.json");
  });
});

describe("manifesto de uma loja", () => {
  const m = manifestoDaLoja({ slug: "salao-da-ana", nome: "Salão da Ana", podeAgendar: true });

  it("abre na página da loja, com o nome dela e escopo que cobre /agendar", () => {
    expect(m).toMatchObject({
      name: "Salão da Ana",
      short_name: "Salão da Ana",
      id: "/salao-da-ana?source=pwa-loja",
      start_url: "/salao-da-ana?source=pwa-loja",
      scope: "/",
      display: "standalone",
      lang: "pt-BR",
    });
    expect(m.shortcuts.map((s) => s.url)).toEqual(["/agendar/salao-da-ana?source=pwa-atalho"]);
  });

  it("nada do diretório em lugar nenhum do manifesto", () => {
    expect(JSON.stringify(m)).not.toMatch(/sou-cliente|buscar|saloes|\/admin|\/login/);
    // a raiz "/" só aparece como escopo; nenhum endereço abre a home do diretório
    for (const url of [m.start_url, m.id, ...m.shortcuts.map((s) => s.url)])
      expect(url.startsWith("/salao-da-ana") || url.startsWith("/agendar/salao-da-ana")).toBe(true);
  });

  it("loja que não agenda online: sem atalho", () => {
    expect(manifestoDaLoja({ slug: "x", nome: "X", podeAgendar: false }).shortcuts).toEqual([]);
  });

  it("nome comprido: short_name de até 30 caracteres", () => {
    const longo = manifestoDaLoja({
      slug: "x",
      nome: "Espaço Aurora de Beleza, Estética e Bem-estar Integral",
      podeAgendar: false,
    });
    expect(longo.short_name.length).toBeLessThanOrEqual(30);
    expect(longo.short_name).toBe("Espaço Aurora de Beleza,…");
  });

  it("ícones iguais aos do manifesto do site", () => {
    const site = JSON.parse(readFileSync("public/manifest-site.json", "utf8")) as {
      icons: unknown;
    };
    expect(ICONES_DO_BRIZU).toEqual(site.icons);
  });
});

describe("GET /api/public/manifesto-loja/<slug>", () => {
  type Get = (ctx: { request: Request; params: { slug: string } }) => Promise<Response>;
  async function get(slug: string): Promise<Response> {
    const mod = await import("@/routes/api/public/manifesto-loja/$slug");
    const handler = (mod.Route.options as unknown as { server: { handlers: { GET: Get } } }).server
      .handlers.GET;
    return handler({ request: new Request(`https://brizu.com.br/x/${slug}`), params: { slug } });
  }

  beforeEach(() => {
    leitura.ler.mockReset();
    leitura.limite.mockReset().mockResolvedValue({ allowed: true });
  });

  it("loja publicada: 200, JSON de manifesto e cache curto", async () => {
    leitura.ler.mockResolvedValue({
      slug: "salao-da-ana",
      nome: "Salão da Ana",
      podeAgendar: true,
    });
    const r = await get("salao-da-ana");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/manifest+json; charset=utf-8");
    expect(r.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await r.json()).toMatchObject({
      name: "Salão da Ana",
      start_url: "/salao-da-ana?source=pwa-loja",
    });
    expect(leitura.ler).toHaveBeenCalledWith("salao-da-ana");
  });

  it("slug fora do formato: 404 sem consultar nada", async () => {
    for (const ruim of ["Loja", "../admin", "a".repeat(161), "a b"]) {
      const r = await get(ruim);
      expect(r.status).toBe(404);
    }
    expect(leitura.ler).not.toHaveBeenCalled();
    expect(leitura.limite).not.toHaveBeenCalled();
  });

  it("não existe e não publicada: o mesmo 404, sem cache público", async () => {
    leitura.ler.mockResolvedValue(null);
    const a = await get("nao-existe");
    const b = await get("nao-publicada");
    for (const r of [a, b]) {
      expect(r.status).toBe(404);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
    expect(await a.text()).toBe(await b.text());
  });

  it("falha de leitura: 503 sem cache; limite estourado: 429", async () => {
    leitura.ler.mockRejectedValue(new Error("catalog_profile_failed"));
    const r = await get("salao-da-ana");
    expect(r.status).toBe(503);
    expect(r.headers.get("cache-control")).toBe("no-store");
    leitura.limite.mockResolvedValue({ allowed: false, retryAfter: 60 });
    expect((await get("salao-da-ana")).status).toBe(429);
  });
});
