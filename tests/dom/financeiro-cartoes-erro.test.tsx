import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Pagamentos por método (PLANO-BRIZU 2.3): o erro da consulta era descartado e a
// tela dizia "Total recebido R$ 0,00 / Nenhuma comanda fechada"; o método
// aparecia cru em inglês ("Cash", "Credit").

const mocks = vi.hoisted(() => ({
  falhar: false,
  leituras: 0,
  loja: { id: "shop-a" } as null | { id: string },
  carregandoLoja: false,
}));

vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: mocks.loja,
    shopId: mocks.loja?.id ?? null,
    loading: mocks.carregandoLoja,
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        gte: () => q,
        lte: () => {
          mocks.leituras += 1;
          return Promise.resolve(
            mocks.falhar
              ? { data: null, error: { message: "falhou" } }
              : {
                  data: [
                    { id: "c1", total_cents: 5000, discount_cents: 0, payment_method: "cash" },
                    { id: "c2", total_cents: 3000, discount_cents: 0, payment_method: "credit" },
                    { id: "c3", total_cents: 1000, discount_cents: 0, payment_method: null },
                  ],
                  error: null,
                },
          );
        },
      };
      return q;
    },
  },
}));

const { Route } = await import("@/routes/_authenticated/admin/financeiro.cartoes");
const Pagina = Route.options.component as ComponentType;

function renderizar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Pagina />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.falhar = false;
  mocks.leituras = 0;
  mocks.loja = { id: "shop-a" };
  mocks.carregandoLoja = false;
});
afterEach(cleanup);

describe("Pagamentos por método", () => {
  it("leitura que falha: aviso com Tentar de novo, nunca R$ 0,00 / nenhuma comanda", async () => {
    mocks.falhar = true;
    renderizar();
    const aviso = await screen.findByText("Não foi possível carregar os pagamentos do período.");
    expect(aviso.closest("[role=alert]")).toBeTruthy();
    expect(screen.queryByText("Total recebido")).toBeNull();
    expect(screen.queryByText("Nenhuma comanda fechada no período.")).toBeNull();

    mocks.falhar = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Total recebido")).toBeTruthy();
    expect(mocks.leituras).toBe(2);
  });

  it("métodos em português, e sem método vira Não informado", async () => {
    renderizar();
    expect(await screen.findByText("Dinheiro")).toBeTruthy();
    expect(screen.getByText("Crédito")).toBeTruthy();
    expect(screen.getByText("Não informado")).toBeTruthy();
    expect(screen.queryByText(/^cash$/i)).toBeNull();
    expect(screen.queryByText(/^credit$/i)).toBeNull();
  });

  it("loja ainda carregando: não manda cadastrar empresa", () => {
    mocks.loja = null;
    mocks.carregandoLoja = true;
    renderizar();
    expect(screen.queryByText("Cadastre uma empresa primeiro.")).toBeNull();
    expect(screen.getByText("Carregando…")).toBeTruthy();
  });
});
