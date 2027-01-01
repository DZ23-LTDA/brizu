import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Nova comanda" num dia com atendimentos sem comanda avisa e oferece ligar a um deles, sem impedir a
// avulsa: ligada, o valor entra uma vez só no financeiro (migração 20261124003148).

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  busca: {} as { comanda?: string },
  validar: null as null | ((s: Record<string, unknown>) => unknown),
  loja: { id: "loja-a" } as { id: string; timezone?: string },
  hoje: vi.fn(),
  ligar: vi.fn(),
  rpc: vi.fn(),
  detalhes: [] as unknown[],
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute:
    () =>
    (opcoes: {
      component: () => ReactNode;
      validateSearch: (s: Record<string, unknown>) => unknown;
    }) => {
      mocks.componente = opcoes.component;
      mocks.validar = opcoes.validateSearch;
      return { ...opcoes, useSearch: () => mocks.busca };
    },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "dona" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, loading: false }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [], loading: false }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: mocks.erro, warning: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/financeiro/abrir-comanda", () => ({
  atendimentosDeHojeSemComanda: (loja: string, fuso: string) => mocks.hoje(loja, fuso),
  abrirComandaDoAtendimento: (loja: string, ag: string) => mocks.ligar(loja, ag),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: mocks.rpc,
    from: (tabela: string) => {
      let id: unknown;
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => {
          if (coluna === "id") id = valor;
          return q;
        },
        in: () => q,
        order: () => q,
        limit: () => Promise.resolve({ data: [], error: null }),
        single: () => {
          mocks.detalhes.push(id);
          return Promise.resolve({
            data: {
              id,
              status: "open",
              total_cents: 5000,
              discount_cents: 0,
              payment_method: null,
              client: { name: "Ana" },
              professional: { name: "Bia" },
            },
            error: null,
          });
        },
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
      };
      void tabela;
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/comandas");

function arvore() {
  const Tela = mocks.componente!;
  return (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Tela />
    </QueryClientProvider>
  );
}
async function novaComanda() {
  const tela = render(arvore());
  fireEvent.click(await screen.findByRole("button", { name: /nova comanda/i }));
  return tela;
}
const ATENDIMENTO = {
  id: "ag-1",
  starts_at: "2026-10-31T13:00:00Z",
  client: { name: "Ana" },
  service: { name: "Corte" },
};

beforeEach(() => {
  mocks.busca = {};
  mocks.loja = { id: "loja-a" };
  mocks.detalhes = [];
  mocks.erro.mockReset();
  mocks.hoje.mockReset().mockResolvedValue([ATENDIMENTO]);
  mocks.ligar
    .mockReset()
    .mockResolvedValue({ ok: true, comandaId: "com-ligada", situacao: "nova" });
  mocks.rpc.mockReset().mockResolvedValue({ data: { id: "com-avulsa" }, error: null });
});
afterEach(cleanup);

describe("Comandas: ligar ao atendimento", () => {
  it("escolher o atendimento abre a comanda dele, com cliente e profissional, e nunca a avulsa", async () => {
    await novaComanda();
    const dialogo = await screen.findByRole("dialog", { name: /é de um atendimento de hoje/i });
    fireEvent.click(within(dialogo).getByRole("button", { name: "10:00, Ana (Corte)" }));
    await waitFor(() => expect(mocks.detalhes).toContain("com-ligada"));
    expect(mocks.ligar).toHaveBeenCalledWith("loja-a", "ag-1");
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Ana, com Bia")).toBeTruthy();
  });

  it("loja de Manaus: confere o dia e escreve a hora no relógio de lá", async () => {
    mocks.loja = { id: "loja-m", timezone: "America/Manaus" };
    await novaComanda();
    expect(await screen.findByRole("button", { name: "09:00, Ana (Corte)" })).toBeTruthy();
    expect(mocks.hoje).toHaveBeenCalledWith("loja-m", "America/Manaus");
  });

  it("a avulsa continua possível depois do aviso", async () => {
    await novaComanda();
    fireEvent.click(await screen.findByRole("button", { name: "Abrir comanda avulsa" }));
    await waitFor(() => expect(mocks.detalhes).toContain("com-avulsa"));
    expect(mocks.rpc).toHaveBeenCalledWith("dz23_open_comanda", { _shop_id: "loja-a" });
    expect(mocks.ligar).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sem atendimento pendente de comanda, abre a avulsa direto", async () => {
    mocks.hoje.mockResolvedValue([]);
    await novaComanda();
    await waitFor(() => expect(mocks.detalhes).toContain("com-avulsa"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sem conseguir conferir o dia, avisa em vez de abrir calada", async () => {
    mocks.hoje.mockResolvedValue(null);
    await novaComanda();
    expect(await screen.findByText(/não foi possível conferir os atendimentos/i)).toBeTruthy();
    expect(mocks.rpc).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("a recusa mostra o motivo e deixa escolher de novo", async () => {
    mocks.ligar.mockResolvedValue({ ok: false, mensagem: "motivo do banco" });
    await novaComanda();
    fireEvent.click(await screen.findByRole("button", { name: "10:00, Ana (Corte)" }));
    await waitFor(() => expect(mocks.erro).toHaveBeenCalledWith("motivo do banco"));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("trocou de loja com a pergunta aberta: ela some (é da loja anterior)", async () => {
    const tela = await novaComanda();
    await screen.findByRole("dialog");
    mocks.loja = { id: "loja-b" };
    tela.rerender(arvore());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("vindo de Hoje ou da Agenda, a comanda do endereço já abre selecionada", async () => {
    const id = "3f0e8a52-7d0b-4b1c-9c55-0a1b2c3d4e5f";
    mocks.busca = { comanda: id };
    render(arvore());
    await waitFor(() => expect(mocks.detalhes).toContain(id));
    expect(mocks.validar!({ comanda: id })).toEqual({ comanda: id });
    expect(mocks.validar!({ comanda: "x' or 1=1" })).toEqual({});
  });
});
