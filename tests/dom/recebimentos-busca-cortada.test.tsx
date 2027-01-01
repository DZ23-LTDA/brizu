import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Lista de Recebimentos cortada (PLANO-BRIZU 2.3h e 2.3j): com a busca parada
 * no teto de páginas e nenhum achado, a tela dizia "Nenhum recebimento
 * encontrado" — igual a "não existe". O servidor diz POR QUE cortou
 * (truncatedBy) e a tela fala de acordo, com a lista vazia ou não.
 */
const estado = vi.hoisted(() => ({
  truncatedBy: null as null | "limit" | "scan",
  receipts: [] as Array<Record<string, unknown>>,
  kpis: { todayCents: 0, weekCents: 0, monthCents: 0 } as null | Record<string, number>,
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: { id: "shop-1", timezone: "America/Sao_Paulo", name: "Studio" },
    shopId: "shop-1",
    loading: false,
    error: null,
    precisaEscolher: false,
  }),
}));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: () => async () => ({
    receipts: estado.receipts,
    kpis: estado.kpis,
    truncated: estado.truncatedBy !== null,
    truncatedBy: estado.truncatedBy,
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

const UM_RECIBO = {
  id: "c1",
  customer: "Ana",
  paymentMethod: "cash",
  amountCents: 1000,
  status: "PAID",
  date: "2026-12-03T10:00:00.000Z",
  itemsSummary: null,
};

afterEach(() => {
  cleanup();
  estado.kpis = { todayCents: 0, weekCents: 0, monthCents: 0 };
});

describe("Recebimentos: indicadores", () => {
  it("indicadores nulos: 'Indisponível' nos três, nunca R$ 0,00, e a lista aparece", async () => {
    estado.truncatedBy = null;
    estado.receipts = [UM_RECIBO];
    estado.kpis = null;
    renderizar();
    expect(await screen.findByText("Ana", {}, PRIMEIRA_TELA)).toBeTruthy();
    expect(screen.getAllByText("Indisponível")).toHaveLength(3);
    expect(screen.queryByText(/R\$\s*0,00/)).toBeNull();
  }, 180_000);
});

describe("Recebimentos: lista cortada", () => {
  it("vazia, busca parada na varredura: avisa que parou, nunca 'nenhum encontrado'", async () => {
    estado.truncatedBy = "scan";
    estado.receipts = [];
    renderizar();
    expect(
      await screen.findByText(
        /A busca parou antes de percorrer os 90 dias e não achou nada/,
        {},
        PRIMEIRA_TELA,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Nenhum recebimento encontrado/)).toBeNull();
  }, 180_000);

  it("vazia, cortada pelo limite: diz que olhou só os 100 mais recentes", async () => {
    estado.truncatedBy = "limit";
    estado.receipts = [];
    renderizar();
    expect(await screen.findByText(/entre os 100 mais recentes/, {}, PRIMEIRA_TELA)).toBeTruthy();
    expect(screen.queryByText(/Nenhum recebimento encontrado/)).toBeNull();
    expect(screen.queryByText(/A busca parou/)).toBeNull();
  }, 180_000);

  it("vazia e completa: nenhum recebimento encontrado", async () => {
    estado.truncatedBy = null;
    estado.receipts = [];
    renderizar();
    expect(
      await screen.findByText(/Nenhum recebimento encontrado/, {}, PRIMEIRA_TELA),
    ).toBeTruthy();
    expect(screen.queryByText(/A busca parou/)).toBeNull();
  }, 180_000);

  it("com achados, busca parada na varredura: o rodapé diz que parou antes dos 90 dias", async () => {
    estado.truncatedBy = "scan";
    estado.receipts = [UM_RECIBO];
    renderizar();
    expect(await screen.findByText(/exibindo o que achou até ali/, {}, PRIMEIRA_TELA)).toBeTruthy();
    expect(screen.queryByText(/Lista cortada/)).toBeNull();
  }, 180_000);

  it("com achados, cortada pelo limite: o rodapé diz que exibe até 100", async () => {
    estado.truncatedBy = "limit";
    estado.receipts = [UM_RECIBO];
    renderizar();
    expect(await screen.findByText(/Lista cortada/, {}, PRIMEIRA_TELA)).toBeTruthy();
    expect(screen.queryByText(/exibindo o que achou até ali/)).toBeNull();
  }, 180_000);
});
