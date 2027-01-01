import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// O clube já cobriu o corte da Bruna e a equipe inclui outro corte, o de um acompanhante: a tela avisa que este será
// cobrado à parte, sem impedir (migração 20261124003486).

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  atendimento: "ag-1" as string | null,
  coberto: vi.fn(),
  incluir: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => ({ comanda: "com-1" }) };
  },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "rec" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "loja" }, loading: false }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [], loading: false }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: mocks.erro, warning: vi.fn(), info: vi.fn() },
}));
vi.mock("@/components/agenda/comprovante-da-equipe", () => ({ ComprovanteDaEquipe: () => null }));
vi.mock("@/components/ui/select", () => {
  const opcoesDe = (filhos: ReactNode): ReactElement<{ value: string }>[] =>
    Children.toArray(filhos).flatMap((f) => {
      if (!isValidElement<{ value?: string; children?: ReactNode }>(f)) return [];
      return f.type === SelectItem
        ? [f as ReactElement<{ value: string }>]
        : opcoesDe(f.props.children);
    });
  const SelectItem = ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  );
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select: (p: { value?: string; onValueChange?: (v: string) => void; children: ReactNode }) => (
      <select value={p.value ?? ""} onChange={(e) => p.onValueChange?.(e.target.value)}>
        <option value="">--</option>
        {opcoesDe(p.children)}
      </select>
    ),
    SelectItem,
    SelectContent: Passa,
    SelectTrigger: Passa,
    SelectValue: () => null,
  };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => {
      if (nome === "brizu_servico_do_clube_na_comanda") return Promise.resolve(mocks.coberto(args));
      if (nome === "brizu_pago_online_da_comanda")
        return Promise.resolve({
          data: [{ pago_cents: 0, contestado: false, perdida: false }],
          error: null,
        });
      return Promise.resolve({ data: nome === "brizu_pode_encerrar" ? true : null, error: null });
    },
    from: (tabela: string) => {
      const comanda = {
        id: "com-1",
        opened_at: "2026-12-01T12:00:00Z",
        status: "open",
        total_cents: 0,
        discount_cents: 0,
        payment_method: null,
        pago_online_cents: 0,
        appointment_id: mocks.atendimento,
        client: { name: "Bruna Lima" },
      };
      const servicos = ["Corte", "Barba"].map((name) => ({
        id: name,
        name,
        price: 80,
        preco_tipo: "fixo",
      }));
      const data = tabela === "comandas" ? [comanda] : tabela === "services" ? servicos : [];
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        order: () => q,
        limit: () => Promise.resolve({ data, error: null }),
        single: () => Promise.resolve({ data: comanda, error: null }),
        insert: (item: unknown) => {
          mocks.incluir(tabela, item);
          return Promise.resolve({ error: null });
        },
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(ok),
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/comandas");

const AVISO = "O Corte de Bruna já está coberto pelo clube. Este será cobrado à parte.";

async function escolher(servico: string) {
  const Tela = mocks.componente!;
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Tela />
    </QueryClientProvider>,
  );
  const opcao = await screen.findByRole("option", { name: new RegExp(servico) });
  fireEvent.change(opcao.closest("select")!, { target: { value: servico } });
}
async function incluiu(servico: string) {
  fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
  await waitFor(() => expect(mocks.incluir).toHaveBeenCalledTimes(1));
  expect(mocks.incluir).toHaveBeenCalledWith(
    "comanda_items",
    expect.objectContaining({ service_id: servico, unit_price_cents: 8000, total_cents: 8000 }),
  );
  expect(mocks.erro).not.toHaveBeenCalled();
}

beforeEach(() => {
  mocks.atendimento = "ag-1";
  mocks.coberto.mockReset().mockReturnValue({ data: "Corte", error: null });
  mocks.incluir.mockReset();
  mocks.erro.mockReset();
});
afterEach(cleanup);

describe("Comanda: serviço que o clube já cobriu", () => {
  it("escolher o mesmo serviço avisa que este será cobrado à parte", async () => {
    await escolher("Corte");
    expect((await screen.findByText(AVISO)).getAttribute("role")).toBe("status");
    expect(mocks.coberto).toHaveBeenCalledWith({ _shop_id: "loja", _comanda_id: "com-1" });
  });

  it.each([
    ["outro serviço", "Barba", { data: "Corte", error: null }],
    ["sem cobertura", "Corte", { data: null, error: null }],
    ["leitura que falhou", "Corte", { data: null, error: { message: "rede" } }],
  ])("%s: não avisa, e o item entra", async (_caso, servico, resposta) => {
    mocks.coberto.mockReturnValue(resposta);
    await escolher(servico);
    await waitFor(() => expect(mocks.coberto).toHaveBeenCalled());
    await act(() => new Promise<void>((pronto) => setTimeout(pronto, 20)));
    expect(screen.queryByText(/coberto pelo clube/)).toBeNull();
    await incluiu(servico);
  });

  it("comanda avulsa: nem pergunta ao banco", async () => {
    mocks.atendimento = null;
    await escolher("Corte");
    await incluiu("Corte");
    expect(mocks.coberto).not.toHaveBeenCalled();
  });

  it("com o aviso na tela, o item é incluído normalmente, com o preço cheio", async () => {
    await escolher("Corte");
    await screen.findByText(AVISO);
    await incluiu("Corte");
  });
});
