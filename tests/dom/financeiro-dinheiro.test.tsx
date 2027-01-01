import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Children, isValidElement } from "react";
import type { ComponentType, ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Financeiro: lançamento e sessão de caixa leem o valor só com inteiros. Antes,
// Number("1.234,56".replace(",", ".")) dava NaN e "1.234" virava R$ 1,23.

const mocks = vi.hoisted(() => ({
  lancados: [] as Array<Record<string, unknown>>,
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
  useNavigate: () => vi.fn(),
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
// Select do Radix vira <select> nativo (o jsdom não abre o popover)
vi.mock("@/components/ui/select", () => {
  const opcoesDe = (filhos: ReactNode): ReactElement[] => {
    const saida: ReactElement[] = [];
    Children.forEach(filhos, (f) => {
      if (!isValidElement(f)) return;
      const props = f.props as { value?: string; children?: ReactNode };
      if (props.value !== undefined && (f.type as { __item?: boolean }).__item) saida.push(f);
      else saida.push(...opcoesDe(props.children));
    });
    return saida;
  };
  // o rótulo aponta para o gatilho
  const idDe = (filhos: ReactNode) => {
    let id: string | undefined;
    Children.forEach(filhos, (f) => {
      if (isValidElement(f)) id ??= (f.props as { id?: string }).id;
    });
    return id;
  };
  const Select = ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value?: string;
    disabled?: boolean;
    onValueChange?: (v: string) => void;
    children: ReactNode;
  }) => (
    <select
      id={idDe(children)}
      disabled={disabled}
      value={value ?? ""}
      onChange={(e) => onValueChange?.(e.target.value)}
    >
      <option value="">--</option>
      {opcoesDe(children).map((o) => {
        const p = o.props as { value: string; children: ReactNode };
        return (
          <option key={p.value} value={p.value}>
            {p.children}
          </option>
        );
      })}
    </select>
  );
  const SelectItem = Object.assign(() => null, { __item: true });
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select,
    SelectItem,
    SelectContent: Passa,
    SelectTrigger: Passa,
    SelectValue: () => null,
  };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      if (nome === "brizu_lancar") {
        mocks.lancados.push(args);
        return Promise.resolve({ data: { ok: true }, error: null });
      }
      if (nome === "brizu_lancamentos_mudados") return Promise.resolve({ data: [], error: null });
      mocks.lidas.push(nome);
      return Promise.resolve({
        data:
          nome === "brizu_financeiro_do_mes"
            ? { receitas_centavos: 0, despesas_centavos: 0, categorias: [] }
            : { itens: [], proximo: null },
        error: null,
      });
    },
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
  mocks.lancados = [];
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
    fireEvent.change(await screen.findByLabelText("Forma"), { target: { value: "pix" } });
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), {
      target: { value: digitado },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Lançar" }));
    });
    await waitFor(() => expect(mocks.lancados).toHaveLength(1));
    expect(mocks.lancados[0]).toMatchObject({ _valor_cents: centavos, _tipo: "income" });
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
      fireEvent.change(await screen.findByLabelText("Forma"), { target: { value: "pix" } });
      fireEvent.change(await screen.findByLabelText("Valor (R$)"), {
        target: { value: "10,00" },
      });
      await waitFor(() => expect(mocks.lidas).toHaveLength(2));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Lançar" }));
      });
      await waitFor(() => expect(mocks.lancados).toHaveLength(1));
      expect(mocks.lancados[0]!._dia).toBe(dia);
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
    fireEvent.change(await screen.findByLabelText("Forma"), { target: { value: "pix" } });
    fireEvent.change(await screen.findByLabelText("Valor (R$)"), {
      target: { value: "1,234" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Lançar" }));
    });
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/^Use o formato 1\.234,56/);
    expect(mocks.lancados).toHaveLength(0);
  });
});
