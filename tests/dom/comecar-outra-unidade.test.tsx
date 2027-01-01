import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 1.231: quem já tem estabelecimento só cria outro pedindo, e lê o que isso custa antes. */
const mocks = vi.hoisted(() => ({
  jaUsou: true,
  busca: {} as { nova?: 1 },
  papel: "owner",
  navegar: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async () => ({ data: mocks.jaUsou, error: null }),
    auth: {
      getSession: async () => ({
        data: {
          session: { user: { email: "ana@exemplo.test", email_confirmed_at: "2026-01-01" } },
        },
      }),
    },
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes, useSearch: () => mocks.busca }),
  useNavigate: () => mocks.navegar,
}));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: <T,>(fn: T) => fn,
}));
vi.mock("@/components/conta/convite-chave-de-acesso", () => ({
  ConviteChaveDeAcesso: () => null,
}));
vi.mock("@/lib/clientes/lookup.functions", () => ({ lookupCep: vi.fn(), lookupCnpj: vi.fn() }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [{ kind: "admin", role: mocks.papel }], loading: false }),
}));
vi.mock("@/components/public/whatsapp-humano", () => ({ WhatsappHumano: () => null }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const { Route } = await import("@/routes/_authenticated/comecar");
const opcoes = (
  Route as unknown as {
    options: { component: ComponentType; validateSearch: (s: object) => object };
  }
).options;
const Pagina = opcoes.component;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.jaUsou = true;
  mocks.busca = {};
  mocks.papel = "owner";
});
afterEach(cleanup);

describe("cadastrar outra unidade", () => {
  it("sem pedir, quem já tem estabelecimento vai para o painel, como antes", async () => {
    render(<Pagina />);
    await waitFor(() =>
      expect(mocks.navegar).toHaveBeenCalledWith({ to: "/admin", replace: true }),
    );
    expect(screen.queryByRole("button", { name: /Criar/ })).toBeNull();
  });

  it("pedindo outra: abre o formulário e avisa antes que paga o próprio plano, sem teste", async () => {
    mocks.busca = { nova: 1 };
    render(<Pagina />);
    expect(await screen.findByText("Cadastrar outra unidade")).toBeTruthy();
    expect(screen.getByText(/Cada unidade paga o próprio plano/)).toBeTruthy();
    expect(await screen.findByText(/esta unidade começa sem teste grátis/)).toBeTruthy();
    expect(mocks.navegar).not.toHaveBeenCalled();
  });

  it("quem nunca usou o teste não lê que a unidade fica sem ele", async () => {
    mocks.busca = { nova: 1 };
    mocks.jaUsou = false;
    render(<Pagina />);
    expect(await screen.findByText(/Cada unidade paga o próprio plano/)).toBeTruthy();
    expect(screen.queryByText(/sem teste grátis/)).toBeNull();
  });

  it.each(["manager", "reception", "admin"])(
    "%s de uma loja pedindo outra volta ao painel, sem formulário",
    async (papel) => {
      mocks.busca = { nova: 1 };
      mocks.papel = papel;
      render(<Pagina />);
      await waitFor(() =>
        expect(mocks.navegar).toHaveBeenCalledWith({ to: "/admin", replace: true }),
      );
      expect(screen.queryByRole("button", { name: /Criar/ })).toBeNull();
    },
  );

  it("só o pedido explícito vale", () => {
    expect(opcoes.validateSearch({ nova: 1 })).toEqual({ nova: 1 });
    expect(opcoes.validateSearch({ nova: "1" })).toEqual({ nova: 1 });
    expect(opcoes.validateSearch({ nova: "0" })).toEqual({});
    expect(opcoes.validateSearch({})).toEqual({});
  });
});
