import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Financeiro: lançamento e sessão de caixa leem o valor só com inteiros. Antes,
// Number("1.234,56".replace(",", ".")) dava NaN e "1.234" virava R$ 1,23.

const mocks = vi.hoisted(() => ({
  inserts: [] as Array<{ tabela: string; linha: Record<string, unknown> }>,
  lidas: [] as string[],
  abrir: vi.fn(),
  fechar: vi.fn(),
  sessao: null as null | Record<string, unknown>,
  erro: vi.fn(),
  loja: { id: "shop-a", timezone: "America/Sao_Paulo" },
  usuario: { id: "dona" },
}));

vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useChildMatches: () => [],
  Outlet: () => null,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.usuario }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: "shop-a", loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: mocks.erro } }));
// todas as abas visíveis (o jsdom não troca aba do Radix por clique)
vi.mock("@/components/ui/tabs", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Tabs: Passa, TabsList: Passa, TabsTrigger: Passa, TabsContent: Passa };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string) => {
      mocks.lidas.push(nome);
      return Promise.resolve({
        data:
          nome === "brizu_financeiro_do_mes"
            ? { receitas_centavos: 0, despesas_centavos: 0, categorias: [] }
            : { itens: [], proximo: null },
        error: null,
      });
    },
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        order: () => q,
        insert: (linha: Record<string, unknown>) => {
          mocks.inserts.push({ tabela, linha });
          return Promise.resolve({ data: null, error: null });
        },
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
      };
      return q;
    },
  },
}));

const { Route } = await import("@/routes/_authenticated/admin/financeiro");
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
  mocks.inserts = [];
  mocks.lidas = [];
  mocks.sessao = null;
  mocks.abrir.mockReset().mockResolvedValue({ ok: true });
  mocks.fechar.mockReset().mockResolvedValue({ differenceCents: 0 });
  mocks.erro.mockReset();
  mocks.loja.timezone = "America/Sao_Paulo";
});
afterEach(cleanup);

describe("Financeiro: lançamento", () => {
  it.each([
    ["1.234,56", 123456],
    ["1234,56", 123456],
    ["1234.56", 123456],
    ["R$ 1.234,56", 123456],
    ["1.234", 123400],
  ])("%j lança %d centavos", async (digitado, centavos) => {
    renderizar();
    fireEvent.change(await screen.findByLabelText("Valor do lançamento (R$)"), {
      target: { value: digitado },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /lançar/i }));
    });
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    expect(mocks.inserts[0]).toMatchObject({
      tabela: "finance_entries",
      linha: { amount_cents: centavos, kind: "income" },
    });
  });

  it.each([
    // 22h em Brasília: em UTC já é 1º de janeiro
    ["America/Sao_Paulo", "2027-01-01T01:00:00Z", "2026-12-31"],
    // 23h30 em Manaus: em Brasília já é 1º de janeiro
    ["America/Manaus", "2027-01-01T03:30:00Z", "2026-12-31"],
    // 0h30 em Noronha: em Brasília ainda é 31 de dezembro
    ["America/Noronha", "2027-01-01T02:30:00Z", "2027-01-01"],
  ])("em %s, às %s, lança em %s e relê o mês e a lista", async (fuso, agora, dia) => {
    mocks.loja.timezone = fuso;
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(agora) });
    try {
      renderizar();
      fireEvent.change(await screen.findByLabelText("Valor do lançamento (R$)"), {
        target: { value: "10,00" },
      });
      await waitFor(() => expect(mocks.lidas).toHaveLength(2));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /lançar/i }));
      });
      await waitFor(() => expect(mocks.inserts).toHaveLength(1));
      expect(mocks.inserts[0].linha.entry_date).toBe(dia);
      await waitFor(() =>
        expect([...mocks.lidas].sort()).toEqual([
          "brizu_financeiro_do_mes",
          "brizu_financeiro_do_mes",
          "brizu_financeiro_lancamentos",
          "brizu_financeiro_lancamentos",
        ]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("ambíguo ('1,234') não lança e explica o formato", async () => {
    renderizar();
    fireEvent.change(await screen.findByLabelText("Valor do lançamento (R$)"), {
      target: { value: "1,234" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /lançar/i }));
    });
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/^Use o formato 1\.234,56/);
    expect(mocks.inserts).toHaveLength(0);
  });
});
