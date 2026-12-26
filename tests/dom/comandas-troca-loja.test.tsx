import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Consulta = { tabela: string; filtros: Record<string, unknown> };

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-a" } as { id: string; timezone?: string } | null,
  consultas: [] as Consulta[],
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => ({}) };
  },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "dona" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.shop, loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// papel na loja ativa (R24): a dona vê a aba "Fechadas" com o histórico todo
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: [{ kind: "admin", shopId: "shop-a", role: "owner" }],
    loading: false,
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: vi.fn(),
    from: (tabela: string) => {
      const filtros: Record<string, unknown> = {};
      const registro = { tabela, filtros };
      mocks.consultas.push(registro);
      // cada loja tem a sua comanda aberta
      const resposta = () => {
        const loja = filtros.shop_id as string;
        if (tabela === "comandas" && "id" in filtros) {
          return {
            data: {
              id: filtros.id,
              shop_id: loja,
              status: "open",
              total_cents: 0,
              discount_cents: 0,
              payment_method: null,
              opened_at: "2026-12-01T12:00:00Z",
              closed_at: null,
            },
            error: null,
          };
        }
        if (tabela === "comandas") {
          return {
            data: [
              {
                id: `comanda-${loja}`,
                status: "open",
                total_cents: 0,
                discount_cents: 0,
                payment_method: null,
                opened_at: "2026-12-01T12:00:00Z",
                closed_at: null,
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      };
      const consulta = {
        select: () => consulta,
        eq: (coluna: string, valor: unknown) => {
          filtros[coluna] = valor;
          return consulta;
        },
        in: () => consulta,
        order: () => consulta,
        limit: () => Promise.resolve(resposta()),
        single: () => Promise.resolve(resposta()),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(resposta()).then(ok),
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/admin/comandas");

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

const detalhes = () => mocks.consultas.filter((c) => c.tabela === "comandas" && "id" in c.filtros);

afterEach(cleanup);

describe("Comandas na troca de loja", () => {
  it("a comanda selecionada na A não vira o detalhe da B", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.consultas = [];
    const { rerender } = renderizar();
    // a primeira comanda da A é selecionada e o detalhe lê a A
    await waitFor(() =>
      expect(detalhes().some((c) => c.filtros.id === "comanda-shop-a")).toBe(true),
    );

    mocks.consultas = [];
    mocks.shop = { id: "shop-b" };
    rerender();
    // na B, o detalhe é da comanda da B; nenhuma leitura de comanda da A com a loja B
    await waitFor(() =>
      expect(detalhes().some((c) => c.filtros.id === "comanda-shop-b")).toBe(true),
    );
    expect(detalhes().some((c) => c.filtros.id === "comanda-shop-a")).toBe(false);
    // e toda leitura do detalhe filtra a loja em vigor
    for (const c of detalhes()) expect(c.filtros.shop_id).toBe("shop-b");
    for (const c of mocks.consultas.filter((x) => x.tabela === "comanda_items")) {
      expect(c.filtros.shop_id).toBe("shop-b");
    }
  });
});

describe("Comandas no relógio da loja", () => {
  // 12:00 UTC = 09:00 em Brasília e 08:00 em Manaus
  it("loja de Manaus: a hora de abertura na lista é a de lá", async () => {
    mocks.shop = { id: "shop-m", timezone: "America/Manaus" };
    renderizar();
    expect(await screen.findByText("01/12/2026, 08:00")).toBeTruthy();
  });
});
