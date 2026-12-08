import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Busca de Recebimentos cortada (PLANO-BRIZU 2.3h): com a busca parada no teto
 * de páginas e nenhum achado, a tela dizia "Nenhum recebimento encontrado" —
 * igual a "não existe". Lista cortada e vazia tem de avisar que a busca parou.
 */
const estado = vi.hoisted(() => ({ truncated: false }));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: { id: "shop-1", name: "Studio" },
    shopId: "shop-1",
    loading: false,
    error: null,
    precisaEscolher: false,
  }),
}));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: () => async () => ({
    receipts: [],
    kpis: { todayCents: 0, weekCents: 0, monthCents: 0 },
    truncated: estado.truncated,
  }),
}));

const { Route } = await import("@/routes/_authenticated/admin/financeiro.recebimentos");
// a 1ª renderização importa a rota inteira: espera maior que a padrão
const PRIMEIRA_TELA = { timeout: 20_000 };

function renderizar() {
  const Pagina = Route.options.component as ComponentType;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Pagina />
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe("Recebimentos: lista vazia", () => {
  it("busca cortada: avisa que a busca parou, nunca 'nenhum recebimento encontrado'", async () => {
    estado.truncated = true;
    renderizar();
    const campo = await screen.findByLabelText(
      "Buscar recebimentos por cliente ou método de pagamento",
      {},
      PRIMEIRA_TELA,
    );
    fireEvent.change(campo, { target: { value: "dinheiro" } });
    expect(await screen.findByText(/A busca parou antes de percorrer os 90 dias/)).toBeTruthy();
    expect(screen.queryByText(/Nenhum recebimento encontrado/)).toBeNull();
  }, 180_000);

  it("sem termo, cortada: diz que olhou só os 100 mais recentes", async () => {
    estado.truncated = true;
    renderizar();
    expect(await screen.findByText(/entre os 100 mais recentes/, {}, PRIMEIRA_TELA)).toBeTruthy();
    expect(screen.queryByText(/Nenhum recebimento encontrado/)).toBeNull();
    expect(screen.queryByText(/A busca parou/)).toBeNull();
  }, 180_000);

  it("completa: nenhum recebimento encontrado", async () => {
    estado.truncated = false;
    renderizar();
    expect(
      await screen.findByText(/Nenhum recebimento encontrado/, {}, PRIMEIRA_TELA),
    ).toBeTruthy();
    expect(screen.queryByText(/A busca parou/)).toBeNull();
  }, 180_000);
});
