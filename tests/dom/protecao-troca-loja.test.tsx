import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Chamada = { fn: string; data: Record<string, unknown> };

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-a" } as { id: string } | null,
  chamadas: [] as Chamada[],
  // políticas que cada loja devolve; a da B fica pendente até o teste soltar
  pendentes: [] as Array<() => void>,
  segurarB: false,
}));

const politica = (loja: string) => ({
  enabled: true,
  free_window_hours: loja === "shop-a" ? 11 : 22,
  partial_window_hours: 2,
  partial_percent: 50,
  no_show_percent: 100,
});

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.shop, loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: (a: { data: Record<string, unknown> }) => unknown) => fn,
}));
const registrar =
  (fn: string, resposta: (data: Record<string, unknown>) => unknown) =>
  ({ data }: { data: Record<string, unknown> }) => {
    mocks.chamadas.push({ fn, data });
    const valor = resposta(data);
    if (mocks.segurarB && data.shopId === "shop-b") {
      return new Promise((ok) => mocks.pendentes.push(() => ok(valor)));
    }
    return Promise.resolve(valor);
  };
vi.mock("@/lib/revenue-protection.functions", () => ({
  getCancellationPolicy: registrar("policy", (d) => politica(d.shopId as string)),
  updateCancellationPolicy: registrar("save", () => ({ ok: true })),
  listWaitingList: registrar("waiting", () => []),
  revenueProtectionMetrics: registrar("metrics", () => ({
    showRate: 90,
    noShowRate: 10,
    protectedRevenue: 0,
    recoveredRevenue: 0,
  })),
}));
vi.mock("@/lib/revenue-charges.functions", () => ({
  listNoShowEvents: () => Promise.resolve([]),
  conferirFaltaNaStripe: () => Promise.resolve({ ok: true, mensagem: "" }),
}));

await import("@/routes/_authenticated/admin/protecao");

function renderizar() {
  const Tela = mocks.componente!;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const arvore = () => (
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>
  );
  const r = render(arvore());
  return { rerender: () => r.rerender(arvore()) };
}

afterEach(cleanup);

describe("Proteção de receita na troca de loja", () => {
  it("a política da A some na troca e nunca é salva na B", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.chamadas = [];
    mocks.pendentes = [];
    mocks.segurarB = true;
    const { rerender } = renderizar();
    // política da A na tela
    expect(await screen.findByDisplayValue("11")).toBeTruthy();

    mocks.shop = { id: "shop-b" };
    rerender();
    // B ainda não respondeu: nada da A na tela, nem botão de salvar
    expect(screen.queryByDisplayValue("11")).toBeNull();
    expect(screen.queryByRole("button", { name: /salvar política/i })).toBeNull();

    // B responde: aparece a política da B, e salvar vai para a B com os valores da B
    await act(async () => {
      for (const solta of mocks.pendentes.splice(0)) solta();
    });
    expect(await screen.findByDisplayValue("22")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /salvar política/i }));
    await act(async () => {});
    const salvos = mocks.chamadas.filter((c) => c.fn === "save");
    expect(salvos).toHaveLength(1);
    expect(salvos[0].data).toMatchObject({ shopId: "shop-b", freeWindowHours: 22 });
  });
});
