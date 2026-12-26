import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R086: o <link rel="manifest"> troca conforme a tela. A troca fica no
 * EnfeitesSobDemanda, logo depois da hidratação, sem esperar o PwaShell, que
 * monta no momento ocioso (dimensão 5, G0 F2). Na página da loja vale o
 * manifesto dela; ao ir para /admin ou /app vale o da área, e voltar para o site devolve o
 * do Brizu. A troca nunca "gruda" o manifesto da loja em outra área.
 */
type Estado = {
  location: { pathname: string };
  matches: {
    routeId: string;
    params: Record<string, string>;
    status: string;
    loaderData?: unknown;
  }[];
};
const router = vi.hoisted(() => ({ estado: null as unknown as Estado }));
vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (s: Estado) => unknown }) => select(router.estado),
}));
vi.mock("@/lib/infra/pwa-install", () => ({
  ehIos: () => false,
  estaInstalado: () => false,
  iniciarCapturaInstalacao: () => {},
  instalarApp: async () => {},
  usePwaInstall: () => "manual",
}));
vi.mock("@/lib/infra/pwa-register", () => ({ registerPwa: () => {} }));
vi.mock("@/components/pwa/PwaShell", () => ({ PwaShell: () => null }));
vi.mock("@/components/pwa/AvisoNovaVersao", () => ({ AvisoNovaVersao: () => null }));
vi.mock("@/components/public/FloatingWhatsApp", () => ({ FloatingWhatsApp: () => null }));

const RAIZ = { routeId: "__root__", params: {}, status: "success" };
const tela = {
  loja: (): Estado => ({
    location: { pathname: "/salao-da-ana" },
    matches: [
      RAIZ,
      {
        routeId: "/$slug",
        params: { slug: "salao-da-ana" },
        status: "success",
        loaderData: { name: "Salão da Ana" },
      },
    ],
  }),
  agendar: (): Estado => ({
    location: { pathname: "/agendar/salao-da-ana" },
    matches: [
      RAIZ,
      {
        routeId: "/agendar/$shopSlug",
        params: { shopSlug: "salao-da-ana" },
        status: "success",
        loaderData: { nome: "Salão da Ana" },
      },
    ],
  }),
  admin: (): Estado => ({
    location: { pathname: "/admin/agenda" },
    matches: [RAIZ, { routeId: "/_authenticated/admin/agenda", params: {}, status: "success" }],
  }),
  app: (): Estado => ({
    location: { pathname: "/app" },
    matches: [RAIZ, { routeId: "/_authenticated/app/", params: {}, status: "success" }],
  }),
  planos: (): Estado => ({
    location: { pathname: "/planos" },
    matches: [RAIZ, { routeId: "/planos", params: {}, status: "success" }],
  }),
  loja404: (): Estado => ({
    location: { pathname: "/link-errado" },
    matches: [RAIZ, { routeId: "/$slug", params: { slug: "link-errado" }, status: "notFound" }],
  }),
};

const manifesto = () => document.querySelector('link[rel="manifest"]')?.getAttribute("href");

beforeEach(() => {
  document.head.innerHTML = '<link rel="manifest" href="/manifest-site.json">';
});

describe("o manifesto da tela troca logo depois da hidratação", () => {
  it("loja → admin → loja → app → site: cada área com o seu, sem grudar", async () => {
    const { EnfeitesSobDemanda } = await import("@/components/enfeites-sob-demanda");
    router.estado = tela.loja();
    const { rerender } = render(<EnfeitesSobDemanda />);
    expect(manifesto()).toBe("/api/public/manifesto-loja/salao-da-ana");

    router.estado = tela.admin();
    rerender(<EnfeitesSobDemanda />);
    expect(manifesto()).toBe("/manifest-admin.json");

    router.estado = tela.agendar();
    rerender(<EnfeitesSobDemanda />);
    expect(manifesto()).toBe("/api/public/manifesto-loja/salao-da-ana");

    router.estado = tela.app();
    rerender(<EnfeitesSobDemanda />);
    expect(manifesto()).toBe("/manifest-app.json");

    router.estado = tela.planos();
    rerender(<EnfeitesSobDemanda />);
    expect(manifesto()).toBe("/manifest-site.json");
    // um link só, nunca dois manifestos ao mesmo tempo
    expect(document.querySelectorAll('link[rel="manifest"]')).toHaveLength(1);
  }, 180_000);

  it("404 da vitrine fica com o manifesto do site", async () => {
    const { EnfeitesSobDemanda } = await import("@/components/enfeites-sob-demanda");
    router.estado = tela.loja404();
    render(<EnfeitesSobDemanda />);
    expect(manifesto()).toBe("/manifest-site.json");
  });
});
