import { render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// As subtelas do Financeiro (/recebimentos e /cartoes) são rotas filhas: sem
// <Outlet/> elas nunca apareciam — a URL mudava e a tela seguia a do Financeiro.
const estado = vi.hoisted(() => ({ filhas: [] as unknown[] }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useChildMatches: () => estado.filhas,
  Outlet: () => <div data-testid="subtela">subtela</div>,
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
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
const { Route } = await import("@/routes/_authenticated/admin/financeiro");

describe("Financeiro: subtelas aparecem", () => {
  beforeEach(() => {
    estado.filhas = [];
  });

  it("com uma subtela ativa, mostra a subtela (Outlet)", async () => {
    estado.filhas = [{ routeId: "/_authenticated/admin/financeiro/recebimentos" }];
    const Pagina = Route.options.component as ComponentType;
    render(<Pagina />);
    expect(screen.getByTestId("subtela")).toBeTruthy();
    // e um caminho de volta para o Financeiro
    expect(screen.getByText("← Financeiro").getAttribute("href")).toBe("/admin/financeiro");
  });

  it("sem subtela ativa, devolve o Financeiro geral (e não o Outlet)", async () => {
    estado.filhas = [];
    // a página só decide qual tela mostrar: basta ver o elemento que ela devolve
    // (desenhar o Financeiro geral exigiria o roteador inteiro)
    const Pagina = Route.options.component as unknown as () => {
      type: { name?: string };
    };
    expect(Pagina().type.name).toBe("FinanceiroGeral");
  });
});
