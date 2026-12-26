import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Financeiro (PLANO-BRIZU 2.3): leitura que falha não pode virar "mês zerado".
// Antes, sem os lançamentos, Receitas/Despesas/Resultado mostravam R$ 0,00 e a
// lista dizia "Nenhum lançamento neste mês."; sem a sessão de caixa, a tela
// oferecia "Abrir caixa" mesmo com um caixa aberto.
// Desde a 20261124003153 (R63), os totais vêm somados do banco e a lista, em páginas: a tela não
// soma o que lista.

const mocks = vi.hoisted(() => ({
  falharMes: false,
  falharLista: false,
  mes: { receitas_centavos: 0, despesas_centavos: 0, categorias: [] as unknown[] },
  paginas: [] as Array<{ itens: unknown[]; proximo: unknown }>,
  chamadas: [] as Array<{ nome: string; args: Record<string, unknown> }>,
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
  useActiveShop: () => ({
    shop: { id: "shop-a", timezone: "America/Sao_Paulo" },
    shopId: "shop-a",
    loading: false,
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/ui/tabs", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Tabs: Passa, TabsList: Passa, TabsTrigger: Passa, TabsContent: Passa };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      mocks.chamadas.push({ nome, args });
      const lista = nome === "brizu_financeiro_lancamentos";
      if (lista ? mocks.falharLista : mocks.falharMes)
        return Promise.resolve({ data: null, error: { message: "falhou" } });
      // a página pedida: o cursor de mentira é o número dela
      const pagina = mocks.paginas[Number(args._antes_id ?? 0)] ?? { itens: [], proximo: null };
      return Promise.resolve({ data: lista ? pagina : mocks.mes, error: null });
    },
    // só finance_categories: os lançamentos vêm pelas rotinas
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        order: () => q,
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
  mocks.falharMes = false;
  mocks.falharLista = false;
  mocks.mes = { receitas_centavos: 0, despesas_centavos: 0, categorias: [] };
  mocks.paginas = [];
  mocks.chamadas = [];
});
afterEach(cleanup);

const lancamento = (id: string, centavos: number) => ({
  id,
  tipo: "income",
  centavos,
  dia: "2026-12-08",
  descricao: `Corte ${id}`,
  categoria: null,
});
const lidas = (nome: string) => mocks.chamadas.filter((c) => c.nome === nome);

describe("Financeiro: leitura que falha", () => {
  it("lançamentos indisponíveis: totais com —, aviso com Tentar de novo, sem 'nenhum lançamento'", async () => {
    mocks.falharMes = true;
    mocks.falharLista = true;
    renderizar();
    const alerta = await screen.findByText(/não foi possível carregar os lançamentos/i);
    expect(alerta.closest("[role=alert]")).toBeTruthy();
    expect(screen.queryByText(/R\$\s*0,00/)).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText("Nenhum lançamento neste mês.")).toBeNull();
    expect(screen.queryByText("Sem dados.")).toBeNull();
    expect(screen.getByText("Lançamentos indisponíveis agora.")).toBeTruthy();

    // um aviso só; tentar de novo relê as duas e, com a leitura boa, o mês vazio aparece como vazio
    mocks.falharMes = false;
    mocks.falharLista = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByText("Nenhum lançamento neste mês.");
    await waitFor(() => expect(screen.getAllByText("R$ 0,00").length).toBeGreaterThanOrEqual(3));
    expect(lidas("brizu_financeiro_do_mes")).toHaveLength(2);
    expect(lidas("brizu_financeiro_lancamentos")).toHaveLength(2);
    expect(screen.queryByText(/não foi possível carregar os lançamentos/i)).toBeNull();
  });

  it("leitura boa: datas em dd/mm/aaaa e totais em reais", async () => {
    mocks.paginas = [{ itens: [lancamento("l1", 12345)], proximo: null }];
    renderizar();
    expect(await screen.findByText("08/12/2026")).toBeTruthy();
    expect(screen.queryByText("2026-12-08")).toBeNull();
    await waitFor(() => expect(screen.queryAllByText("—").length).toBe(0));
    expect(screen.queryByRole("button", { name: "Ver mais" })).toBeNull();
  });

  it("os totais e o DRE são os do banco, não a soma da página que está na tela", async () => {
    mocks.mes = {
      receitas_centavos: 999_900,
      despesas_centavos: 100_000,
      categorias: [
        { categoria: "c1", nome: "Mista", tipo: "income", total_centavos: 999_900 },
        { categoria: "c1", nome: "Mista", tipo: "expense", total_centavos: 60_000 },
        { categoria: null, nome: null, tipo: "expense", total_centavos: 40_000 },
      ],
    };
    mocks.paginas = [{ itens: [lancamento("l1", 100)], proximo: null }];
    renderizar();
    expect((await screen.findAllByText("R$ 9.999,00")).length).toBe(2);
    expect(screen.getByText("R$ 1.000,00")).toBeTruthy();
    expect(screen.getAllByText("R$ 8.999,00").length).toBe(2);
    // a mesma categoria com receita e despesa aparece nas duas, sem somar uma na outra
    expect(screen.getAllByText("Mista")).toHaveLength(2);
    expect(screen.getByText("R$ 600,00")).toBeTruthy();
    expect(screen.getByText("R$ 400,00")).toBeTruthy();
  });

  it("'Ver mais' pede a próxima página pelo cursor e junta; a falha dela não apaga a lista", async () => {
    const cursor = { antes_do_dia: "2026-12-08", antes_de: "2026-12-08T10:00:00Z", antes_id: "1" };
    mocks.paginas = [
      { itens: [lancamento("l1", 100)], proximo: cursor },
      { itens: [lancamento("l2", 200)], proximo: null },
    ];
    renderizar();
    await screen.findByText("Corte l1");
    mocks.falharLista = true;
    fireEvent.click(screen.getByRole("button", { name: "Ver mais" }));
    const aviso = await screen.findByText("Não foi possível carregar os lançamentos do mês.");
    expect(aviso.closest("[role=alert]")).toBeTruthy();
    expect(screen.getByText("Corte l1")).toBeTruthy();

    mocks.falharLista = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByText("Corte l2");
    expect(screen.getByText("Corte l1")).toBeTruthy();
    expect(lidas("brizu_financeiro_lancamentos").at(-1)?.args).toMatchObject({
      _shop_id: "shop-a",
      _antes_do_dia: cursor.antes_do_dia,
      _antes_de: cursor.antes_de,
      _antes_id: cursor.antes_id,
    });
    expect(screen.queryByRole("button", { name: "Ver mais" })).toBeNull();
  });

  it("sem falha: o mês vazio continua mostrando o estado vazio", async () => {
    renderizar();
    await waitFor(() => expect(screen.getByText("Nenhum lançamento neste mês.")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
