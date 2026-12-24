import { render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

// As subtelas de Configurações (/recebimentos e /integracoes) são rotas filhas:
// sem <Outlet/> elas nunca apareciam — a URL mudava e a tela seguia a geral.
const estado = vi.hoisted(() => ({ filhas: [] as unknown[] }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useChildMatches: () => estado.filhas,
  Outlet: () => <div data-testid="subtela">subtela</div>,
  Link: ({ children, to }: { children?: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/hooks/use-contexts", () => ({ useUserContexts: () => ({ active: null }) }));
vi.mock("@/hooks/use-current-shop", () => ({
  useCurrentShop: () => ({ shop: null, loading: true, error: null }),
}));
// as telas migradas resolvem a loja pelo useActiveShop
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: null,
    shopId: null,
    loading: true,
    error: null,
    precisaEscolher: false,
  }),
}));

// A tela é carregada UMA vez, aqui no topo (depois dos vi.mock): o import frio da rota é lento e, dentro do
// primeiro `it`, comia o prazo de 15 s do teste com a suíte inteira em paralelo. Aqui é preparação do arquivo.
const { Route } = await import("@/routes/_authenticated/admin/configuracoes");

describe("Configurações: subtelas aparecem", () => {
  it("com uma subtela ativa, mostra a subtela (Outlet) e o caminho de volta", async () => {
    estado.filhas = [{ routeId: "/_authenticated/admin/configuracoes/recebimentos" }];
    const Pagina = Route.options.component as ComponentType;
    render(<Pagina />);
    expect(screen.getByTestId("subtela")).toBeTruthy();
    expect(screen.getByText("← Configurações").getAttribute("href")).toBe("/admin/configuracoes");
  });

  it("sem subtela ativa, devolve as Configurações gerais (e não o Outlet)", async () => {
    estado.filhas = [];
    const Pagina = Route.options.component as () => { type: unknown };
    const el = Pagina();
    expect(typeof el.type).toBe("function");
    expect((el.type as { name?: string }).name).toBe("ConfiguracoesGerais");
  });
});
