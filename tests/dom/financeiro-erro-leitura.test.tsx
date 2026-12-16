import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Financeiro (PLANO-BRIZU 2.3): leitura que falha não pode virar "mês zerado".
// Antes, sem os lançamentos, Receitas/Despesas/Resultado mostravam R$ 0,00 e a
// lista dizia "Nenhum lançamento neste mês."; sem a sessão de caixa, a tela
// oferecia "Abrir caixa" mesmo com um caixa aberto.

const mocks = vi.hoisted(() => ({
  falharLancamentos: false,
  falharCaixa: false,
  leiturasLancamentos: 0,
  leiturasCaixa: 0,
  lancamentos: [] as Array<Record<string, unknown>>,
}));

vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useChildMatches: () => [],
  Outlet: () => null,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "dona" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "shop-a" }, shopId: "shop-a", loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/ui/tabs", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Tabs: Passa, TabsList: Passa, TabsTrigger: Passa, TabsContent: Passa };
});
vi.mock("@/lib/financeiro/finance.functions", () => ({
  currentCashSession: () => {
    mocks.leiturasCaixa += 1;
    return mocks.falharCaixa ? Promise.reject(new Error("rede")) : Promise.resolve(null);
  },
  openCashSession: vi.fn(),
  closeCashSession: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        gte: () => q,
        order: () => q,
        limit: () => {
          // só finance_entries usa .limit()
          mocks.leiturasLancamentos += 1;
          return Promise.resolve(
            mocks.falharLancamentos
              ? { data: null, error: { message: "falhou" } }
              : { data: mocks.lancamentos, error: null },
          );
        },
        // finance_categories (sem .limit())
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
  mocks.falharLancamentos = false;
  mocks.falharCaixa = false;
  mocks.leiturasLancamentos = 0;
  mocks.leiturasCaixa = 0;
  mocks.lancamentos = [];
});
afterEach(cleanup);

describe("Financeiro: leitura que falha", () => {
  it("lançamentos indisponíveis: totais com —, aviso com Tentar de novo, sem 'nenhum lançamento'", async () => {
    mocks.falharLancamentos = true;
    renderizar();
    const alerta = await screen.findByText(/não foi possível carregar os lançamentos/i);
    expect(alerta.closest("[role=alert]")).toBeTruthy();
    expect(screen.queryByText(/R\$\s*0,00/)).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText("Nenhum lançamento neste mês.")).toBeNull();
    expect(screen.queryByText("Sem dados.")).toBeNull();
    expect(screen.getByText("Lançamentos indisponíveis agora.")).toBeTruthy();

    // tentar de novo relê e, com a leitura boa, o mês vazio aparece como vazio
    mocks.falharLancamentos = false;
    const antes = mocks.leiturasLancamentos;
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "Tentar de novo" })
        .find((b) => b.closest("[role=alert]")?.textContent?.includes("lançamentos"))!,
    );
    await screen.findByText("Nenhum lançamento neste mês.");
    expect(mocks.leiturasLancamentos).toBeGreaterThan(antes);
    expect(screen.queryByText(/não foi possível carregar os lançamentos/i)).toBeNull();
  });

  it("leitura boa: datas em dd/mm/aaaa e totais em reais", async () => {
    mocks.lancamentos = [
      {
        id: "l1",
        kind: "income",
        amount_cents: 12345,
        entry_date: "2026-12-08",
        description: "Corte",
        category_id: null,
        finance_categories: null,
      },
    ];
    renderizar();
    expect(await screen.findByText("08/12/2026")).toBeTruthy();
    expect(screen.queryByText("2026-12-08")).toBeNull();
    expect(screen.queryAllByText("—").length).toBe(0);
  });

  it("caixa indisponível: não oferece 'Abrir caixa', oferece Tentar de novo", async () => {
    mocks.falharCaixa = true;
    renderizar();
    const aviso = await screen.findByText("Não foi possível conferir o caixa agora.");
    expect(aviso.closest("[role=alert]")).toBeTruthy();
    expect(screen.queryByText("Abrir caixa")).toBeNull();
    expect(screen.queryByRole("button", { name: "Abrir" })).toBeNull();

    mocks.falharCaixa = false;
    const antes = mocks.leiturasCaixa;
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "Tentar de novo" })
        .find((b) => b.closest("[role=alert]")?.textContent?.includes("caixa"))!,
    );
    await screen.findByText("Abrir caixa");
    expect(mocks.leiturasCaixa).toBeGreaterThan(antes);
  });

  it("sem falha: o mês vazio continua mostrando o estado vazio", async () => {
    renderizar();
    await waitFor(() => expect(screen.getByText("Nenhum lançamento neste mês.")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
