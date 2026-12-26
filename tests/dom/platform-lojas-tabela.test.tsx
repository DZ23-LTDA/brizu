import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * F17 (fatia 2): a tabela de lojas da plataforma, que era uma <table> crua dentro de um Card, passa a ser a
 * região que rola nomeada e alcançável pelo teclado (como as outras tabelas da plataforma), com a coluna da
 * loja fixa à esquerda ao rolar de lado no celular.
 */
const LOJAS = [
  {
    id: "loja-1",
    name: "Barbearia do Zé com um nome bem comprido para estourar",
    slug: "ze",
    cnpj: null,
    city: "Brasília",
    state: "DF",
    plan: "pro",
    plan_status: "active",
    owner_id: "dono-1",
    marketplace_visible: true,
    suspensa_em: null,
    oculta_em: null,
    created_at: "2026-01-01T00:00:00Z",
    owner_email: "dono@exemplo.test",
    owner_last_sign_in: null,
    professionals_count: 2,
    clients_count: 10,
    appointments_count: 30,
    revenue_cents: 123456,
  },
];

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => ({ options: opcoes }),
  Link: ({ children }: { children: ReactNode }) => <a href="/x">{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: <T,>(fn: T) => fn }));
vi.mock("@/lib/plataforma/platform-centers.functions", () => ({
  platformListShopsEnriched: async () => ({ items: LOJAS }),
  platformToggleMarketplace: vi.fn(async () => ({ ok: true })),
  platformChangeShopOwner: vi.fn(),
  platformDeleteShop: vi.fn(),
}));
vi.mock("@/lib/plataforma/platform-shops.functions", () => ({
  platformSuspendShop: vi.fn(),
  platformReactivateShop: vi.fn(),
  platformChangeShopPlan: vi.fn(),
  platformImpersonateShopOwner: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(cleanup);

// A tela é carregada UMA vez, aqui no topo (depois dos vi.mock): o import frio da rota é lento e, dentro do
// primeiro `it`, comia o prazo de 15 s do teste com a suíte inteira em paralelo. Aqui é preparação do arquivo.
const m = (await import("@/routes/_authenticated/platform.barbershops")) as unknown as {
  Route: { options: { component: () => ReactNode } };
};
const Pagina = m.Route.options.component;

async function abrir() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Pagina />
    </QueryClientProvider>,
  );
  return screen.findByRole("region", { name: "Lojas da plataforma" });
}

describe("Plataforma: tabela de lojas", () => {
  it("a rolagem lateral é uma região nomeada e alcançável pelo teclado", async () => {
    const regiao = await abrir();
    expect(regiao.getAttribute("tabindex")).toBe("0");
    // o teclado chega à região (é por ela que se rola a lista de lado com as setas)
    regiao.focus();
    expect(document.activeElement).toBe(regiao);
    expect(within(regiao).getByRole("table")).toBeTruthy();
    expect(within(regiao).getByText(/Barbearia do Zé/)).toBeTruthy();
  });

  it("a coluna da loja fica fixa à esquerda (cabeçalho e linhas) e tem fundo opaco", async () => {
    const regiao = await abrir();
    const cab = within(regiao).getByRole("columnheader", { name: "Nome / CNPJ" });
    expect(cab.className).toContain("sticky");
    expect(cab.className).toContain("left-0");
    expect(cab.className).toMatch(/(^|\s)bg-(muted|background|card)(\s|$)/);
    const celula = within(regiao)
      .getByText(/Barbearia do Zé/)
      .closest("td")!;
    expect(celula.className).toContain("sticky");
    expect(celula.className).toContain("left-0");
    expect(celula.className).toContain("bg-background");
  });

  it("as ações de cada loja seguem acessíveis pelo nome", async () => {
    const regiao = await abrir();
    expect(within(regiao).getByRole("button", { name: /Ações de Barbearia do Zé/ })).toBeTruthy();
    expect(within(regiao).getByLabelText(/Permitir Barbearia do Zé .* na vitrine/)).toBeTruthy();
  });

  it("ocultar da vitrine pede o motivo antes de gravar", async () => {
    const { platformToggleMarketplace } =
      await import("@/lib/plataforma/platform-centers.functions");
    const regiao = await abrir();
    fireEvent.click(within(regiao).getByLabelText(/Permitir Barbearia do Zé/));
    const dialogo = await screen.findByRole("dialog");
    const ocultar = within(dialogo).getByRole("button", { name: "Ocultar" });
    expect((ocultar as HTMLButtonElement).disabled).toBe(true);
    expect(platformToggleMarketplace).not.toHaveBeenCalled();
    fireEvent.change(within(dialogo).getByLabelText(/Motivo/), { target: { value: "denúncia" } });
    fireEvent.click(ocultar);
    await waitFor(() =>
      expect(platformToggleMarketplace).toHaveBeenCalledWith({
        data: { shop_id: "loja-1", visible: false, reason: "denúncia" },
      }),
    );
  });
});
