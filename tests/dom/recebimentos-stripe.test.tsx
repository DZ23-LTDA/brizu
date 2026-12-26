import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Configurações → Recebimentos: só a conta Stripe Connect da loja (cartão e Pix).
// O status vem da conta Connect, e o botão abre o cadastro hospedado da Stripe.
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ active: { shopId: "shop-1" } }),
}));
vi.mock("@/hooks/use-current-shop", () => ({
  useCurrentShop: () => ({
    shop: { id: "shop-1", timezone: "America/Sao_Paulo", name: "Studio" },
    loading: false,
    error: null,
  }),
}));
// as telas migradas resolvem a loja pelo useActiveShop
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: { id: "shop-1", timezone: "America/Sao_Paulo", name: "Studio" },
    shopId: "shop-1",
    loading: false,
    error: null,
    precisaEscolher: false,
  }),
}));

// a página tem um Link para Proteção de Receita; aqui não há RouterProvider
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children?: ReactNode }) => <a href="#x">{children}</a>,
}));

const cliente = vi.hoisted(() => ({
  getSettings: vi.fn(),
  getStripeOnboardingUrl: vi.fn(),
}));
vi.mock("@/lib/financeiro/payments-api", () => ({ paymentsClient: cliente }));

const avisos = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast: avisos }));

const assign = vi.fn();

// A rota é importada uma vez, fora dos testes: a importação é a parte pesada.
const { Route } = await import("@/routes/_authenticated/admin/configuracoes/recebimentos");

/**
 * Primeira renderização da tela em cada teste: espera maior que os 5 s do setup.
 * Medido em 2026-12-02: com a suíte completa (carga ~10) a 1ª renderização passava
 * dos 5 s do findBy e o teste falhava de vez em quando, passando sozinho.
 */
const PRIMEIRA_TELA = { timeout: 20_000 };

function montar() {
  const Pagina = Route.options.component as ComponentType;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Pagina />
    </QueryClientProvider>,
  );
}

// o window.location original volta depois de cada teste (nada vaza para o próximo)
const locationOriginal = Object.getOwnPropertyDescriptor(window, "location");

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, search: "", assign },
  });
});

afterEach(() => {
  if (locationOriginal) Object.defineProperty(window, "location", locationOriginal);
});

describe("Recebimentos: conta Stripe Connect", () => {
  it("sem conta: mostra 'Não conectada' e o botão abre o cadastro da Stripe", async () => {
    cliente.getSettings.mockResolvedValue({ shopId: "shop-1", stripeStatus: "NOT_CONNECTED" });
    cliente.getStripeOnboardingUrl.mockResolvedValue({
      url: "https://connect.stripe.com/setup/e/acct_1/abc",
    });
    montar();

    expect(await screen.findByText("Não conectada", {}, PRIMEIRA_TELA)).toBeTruthy();
    // não sobra nada da Woovi nem do campo de chave Pix
    expect(screen.queryByLabelText(/chave pix/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/woovi/i);

    fireEvent.click(screen.getByRole("button", { name: /conectar com a stripe/i }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://connect.stripe.com/setup/e/acct_1/abc"),
    );
    expect(cliente.getStripeOnboardingUrl).toHaveBeenCalledWith("shop-1");
  }, 180_000);

  it("endereço fora da Stripe é recusado e não navega", async () => {
    cliente.getSettings.mockResolvedValue({ shopId: "shop-1", stripeStatus: "ONBOARDING_PENDING" });
    cliente.getStripeOnboardingUrl.mockResolvedValue({ url: "https://stripe.com.golpe.example/x" });
    montar();

    fireEvent.click(
      await screen.findByRole("button", { name: /continuar cadastro na stripe/i }, PRIMEIRA_TELA),
    );
    await waitFor(() => expect(avisos.error).toHaveBeenCalled());
    expect(assign).not.toHaveBeenCalled();
  }, 180_000);

  it("conta ativa: mostra 'Ativa' e oferece atualizar os dados", async () => {
    cliente.getSettings.mockResolvedValue({ shopId: "shop-1", stripeStatus: "ACTIVE" });
    montar();
    expect(await screen.findByText("Ativa", {}, PRIMEIRA_TELA)).toBeTruthy();
    expect(screen.getByRole("button", { name: /atualizar dados na stripe/i })).toBeTruthy();
  }, 180_000);
});
