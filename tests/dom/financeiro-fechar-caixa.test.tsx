import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fechar caixa no Financeiro (PLANO-BRIZU 2.3f, ALTO do Codex): a RPC fecha o
// caixa e SÓ ENTÃO responde. Resposta sem o valor esperado não pode virar erro
// (o operador tentaria fechar de novo) nem "Diferença: R$ 0,00"; e qualquer
// erro relê o caixa, porque a resposta pode ter se perdido depois do fechamento.

const mocks = vi.hoisted(() => ({
  fechar: vi.fn(),
  leiturasCaixa: 0,
  sucesso: vi.fn(),
  aviso: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useChildMatches: () => [],
  Outlet: () => null,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "dona" } }) }));
const LOJA = vi.hoisted(() => ({ id: "shop-a" }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: LOJA, shopId: LOJA.id, loading: false }),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.sucesso, error: mocks.erro, warning: mocks.aviso },
}));
vi.mock("@/components/ui/tabs", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Tabs: Passa, TabsList: Passa, TabsTrigger: Passa, TabsContent: Passa };
});
vi.mock("@/lib/financeiro/finance.functions", () => ({
  currentCashSession: () => {
    mocks.leiturasCaixa += 1;
    return Promise.resolve({
      id: "sessao-1",
      opened_at: "2026-12-08T12:00:00Z",
      opening_amount_cents: 10000,
    });
  },
  openCashSession: vi.fn(),
  closeCashSession: (a: unknown) => mocks.fechar(a),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        gte: () => q,
        order: () => q,
        limit: () => Promise.resolve({ data: [], error: null }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
      };
      return q;
    },
  },
}));

const { Route } = await import("@/routes/_authenticated/admin/financeiro");
const Pagina = Route.options.component as ComponentType;

async function fecharCom(valor: string) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Pagina />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByLabelText("Valor fechamento (R$)"), {
    target: { value: valor },
  });
  const antes = mocks.leiturasCaixa;
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /fechar caixa/i }));
  });
  return antes;
}

beforeEach(() => {
  mocks.fechar.mockReset();
  mocks.leiturasCaixa = 0;
  mocks.sucesso.mockReset();
  mocks.aviso.mockReset();
  mocks.erro.mockReset();
});
afterEach(cleanup);

describe("Financeiro: fechar caixa", () => {
  it("resposta completa: sucesso com a diferença do banco", async () => {
    mocks.fechar.mockResolvedValue({ ok: true, expectedCents: 10000, differenceCents: 250 });
    await fecharCom("102,50");
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalled());
    expect(String(mocks.sucesso.mock.calls[0]![0])).toMatch(/Diferença: R\$ 2,50/);
    expect(mocks.aviso).not.toHaveBeenCalled();
  });

  it("resposta sem o esperado: fechado com aviso, nunca 'Diferença: R$ 0,00' nem erro", async () => {
    mocks.fechar.mockResolvedValue({ ok: true, expectedCents: null, differenceCents: null });
    const antes = await fecharCom("100,00");
    await waitFor(() => expect(mocks.aviso).toHaveBeenCalled());
    expect(String(mocks.aviso.mock.calls[0]![0])).toMatch(/Caixa fechado/);
    expect(mocks.sucesso).not.toHaveBeenCalled();
    expect(mocks.erro).not.toHaveBeenCalled();
    // relê o caixa: a tela deixa de mostrá-lo aberto
    await waitFor(() => expect(mocks.leiturasCaixa).toBeGreaterThan(antes));
  });

  it("erro no fechamento: mostra o erro e relê o caixa (a resposta pode ter se perdido)", async () => {
    mocks.fechar.mockRejectedValue(new Error("tempo esgotado"));
    const antes = await fecharCom("100,00");
    await waitFor(() => expect(mocks.erro).toHaveBeenCalledWith("tempo esgotado"));
    await waitFor(() => expect(mocks.leiturasCaixa).toBeGreaterThan(antes));
  });
});
