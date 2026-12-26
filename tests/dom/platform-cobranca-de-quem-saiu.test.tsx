import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/** R64: a plataforma vê a cobrança de quem deixou de ser a dona que a Stripe não confirmou como encerrada. */
const presas = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => ({ options: opcoes }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: <T,>(fn: T) => fn }));
vi.mock("@/lib/plataforma/billing-override.functions", () => ({
  listOverrides: async () => ({ items: [] }),
  listShopsForBilling: async () => ({ items: [] }),
  billingDashboard: async () => ({}),
  createOverride: vi.fn(),
  revokeOverride: vi.fn(),
  cobrancasDeQuemSaiu: presas,
  listCasosDoTesteGratis: async () => ({ items: [] }),
}));

afterEach(cleanup);

const m = (await import("@/routes/_authenticated/platform.billing")) as unknown as {
  Route: { options: { component: () => ReactNode } };
};
const Pagina = m.Route.options.component;

function abrir() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Pagina />
    </QueryClientProvider>,
  );
}

describe("Plataforma: cobrança de quem deixou de ser a dona", () => {
  it("mostra o estabelecimento, o código na Stripe, o erro e o que fazer", async () => {
    presas.mockResolvedValue({
      items: [
        {
          shop_id: "loja-1",
          loja: "Salão da Bia",
          anterior: "ana",
          ambiente: "live",
          tipo: "assinatura",
          referencia: "sub_123",
          tentativas: 3,
          ultimo_erro: "StripeConnectionError",
          criada_em: "2026-12-25T12:00:00Z",
        },
      ],
    });
    abrir();
    const aviso = await screen.findByRole("alert");
    expect(within(aviso).getByText("Salão da Bia")).toBeTruthy();
    expect(within(aviso).getByText("sub_123")).toBeTruthy();
    expect(aviso.textContent).toContain("3 tentativas");
    expect(aviso.textContent).toContain("StripeConnectionError");
    expect(aviso.textContent).toContain("cancele a assinatura");
  });

  it("sem pendência, nenhum aviso", async () => {
    presas.mockResolvedValue({ items: [] });
    abrir();
    await vi.waitFor(() => expect(presas).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("não conseguiu conferir: diz isso, em vez de parecer que está tudo certo", async () => {
    presas.mockRejectedValue(new Error("fora do ar"));
    abrir();
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível conferir");
  });
});
