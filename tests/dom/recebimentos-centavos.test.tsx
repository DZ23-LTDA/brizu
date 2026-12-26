import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// F12: recebimentos vinham em centavos (total_cents) e eram exibidos como reais (100×)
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
    shop: { id: "shop-1", name: "Studio", timezone: "America/Manaus" },
    shopId: "shop-1",
    loading: false,
    error: null,
    precisaEscolher: false,
  }),
}));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: () => async () => ({
    receipts: [
      {
        id: "c1",
        customer: "=1+1;Ana",
        paymentMethod: "pix",
        amountCents: 12345,
        status: "PAID",
        date: "2026-11-25T10:00:00.000Z",
        itemsSummary: null,
      },
    ],
    kpis: { todayCents: 12345, weekCents: 50000, monthCents: 250000 },
    truncated: false,
  }),
}));

// A rota é importada uma vez, fora do teste: a importação é a parte pesada.
const { Route } = await import("@/routes/_authenticated/admin/financeiro.recebimentos");

/**
 * Primeira renderização do arquivo: espera maior que os 5 s do setup.
 * Medido em 2026-12-02: com a máquina parada (carga 0,85) este teste leva 5,4 s
 * no projeto dom; com a suíte completa (carga ~10) a 1ª renderização passava dos
 * 5 s do findBy e o teste falhava de vez em quando, passando sozinho.
 */
const PRIMEIRA_TELA = { timeout: 20_000 };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Recebimentos: valores em centavos exibidos em reais", () => {
  it("R$ 123,45 (não R$ 12.345,00) na lista e nos indicadores", async () => {
    const Pagina = Route.options.component as ComponentType;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Pagina />
      </QueryClientProvider>,
    );
    // o Intl coloca um espaço não separável (U+00A0) entre "R$" e o número
    const ESPACO_FIXO = String.fromCharCode(0xa0);
    // só o elemento que contém o valor (sem filhos): ancestrais não contam em dobro
    const texto = (s: string) => (_: string, el: Element | null) =>
      !!el && el.children.length === 0 && (el.textContent ?? "").split(ESPACO_FIXO).join(" ") === s;
    // exatamente 2: o indicador "Hoje" e a linha da lista
    expect(await screen.findAllByText(texto("R$ 123,45"), {}, PRIMEIRA_TELA)).toHaveLength(2);
    expect(screen.getByText(texto("R$ 500,00"))).toBeTruthy();
    expect(screen.getByText(texto("R$ 2.500,00"))).toBeTruthy();
    expect(screen.queryByText(texto("R$ 12.345,00"))).toBeNull();
    // a hora do recebimento é a da loja (10:00 UTC = 06:00 em Manaus)
    expect(screen.getByText(/25\/11\/2026, 06:00/)).toBeTruthy();

    // R64: o nome do cliente é uma fórmula, e o arquivo exportado a leva como texto
    const arquivos: Blob[] = [];
    // o jsdom não traz estas duas
    URL.createObjectURL = (b) => (arquivos.push(b as Blob), "blob:x");
    URL.revokeObjectURL = () => {};
    const clique = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    // 23:30 de 24/12 em Manaus; em Brasília já é dia 25: o nome do arquivo leva o dia da loja
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T03:30:00Z") });
    fireEvent.click(screen.getByRole("button", { name: "Exportar" }));
    expect((clique.mock.contexts[0] as HTMLAnchorElement).download).toBe(
      "recebimentos-2026-12-24.csv",
    );
    const linhas = (await arquivos[0]!.text()).trimEnd().split("\r\n");
    expect(linhas[1]).toMatch(/^2026-11-25T10:00:00.000Z;"'=1\+1;Ana";[^;]+;12345;PAID$/);
  }, 180_000); // a rota inteira é importada: o primeiro carregamento é lento na suíte completa
});
