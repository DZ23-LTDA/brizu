import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 3377: papel não nasce em conta só de telefone. Quem chega sem e-mail recebe o caminho antes do formulário. */
const mocks = vi.hoisted(() => ({
  sessao: null as unknown,
  sair: vi.fn(async () => ({ error: null as unknown })),
  navegar: vi.fn(),
  busca: {} as { nova?: 1; indicacao?: string },
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async () => ({ data: false, error: null }),
    auth: { getSession: async () => ({ data: { session: mocks.sessao } }), signOut: mocks.sair },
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
  useUserContexts: () => ({ contexts: [], loading: false }),
}));
vi.mock("@/components/public/whatsapp-humano", () => ({ WhatsappHumano: () => null }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const { Route } = await import("@/routes/_authenticated/comecar");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

const AVISO = "Para criar ou administrar um estabelecimento, use uma conta com e-mail e senha.";
const conta = (
  email: string | null,
  email_confirmed_at: string | null = "2026-01-01T00:00:00Z",
) => ({
  user: { email, email_confirmed_at },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.busca = {};
});
afterEach(cleanup);

describe("criar estabelecimento com conta só de telefone", () => {
  it.each([
    ["do WhatsApp", conta("wa_5511977770001@dz23.local")],
    ["sem e-mail", conta(null)],
    ["com e-mail por confirmar", conta("ana@exemplo.test", null)],
  ])("conta %s: mostra o caminho no lugar do formulário", async (_nome, sessao) => {
    mocks.sessao = sessao;
    render(<Pagina />);
    expect(await screen.findByText(AVISO)).toBeTruthy();
    expect(screen.queryByText("Crie sua empresa")).toBeNull();
  });

  it("o primeiro caminho é pôr o e-mail nesta conta", async () => {
    mocks.sessao = conta("wa_5511977770001@dz23.local");
    render(<Pagina />);
    fireEvent.click(await screen.findByRole("button", { name: "Colocar e-mail nesta conta" }));
    expect(mocks.navegar).toHaveBeenCalledWith({ to: "/app/perfil", hash: "email-da-conta" });
    expect(mocks.sair).not.toHaveBeenCalled();
  });

  it.each([
    ["sem nada no link", {}, "/comecar"],
    ["com o código de quem indicou", { indicacao: "BCDFGHJK" }, "/comecar?indicacao=BCDFGHJK"],
    [
      "outra unidade, com código",
      { nova: 1 as const, indicacao: "BCDFGHJK" },
      "/comecar?nova=1&indicacao=BCDFGHJK",
    ],
  ])("o botão sai desta conta e a volta leva o link: %s", async (_nome, busca, volta) => {
    mocks.busca = busca;
    mocks.sessao = conta("wa_5511977770001@dz23.local");
    render(<Pagina />);
    fireEvent.click(await screen.findByRole("button", { name: "Usar outra conta" }));
    await waitFor(() =>
      expect(mocks.navegar).toHaveBeenCalledWith({
        to: "/login",
        search: { cadastro: true, redirect: volta },
      }),
    );
    expect(mocks.sair).toHaveBeenCalledWith({ scope: "local" });
  });

  it("não conseguiu sair: fica na tela e não navega", async () => {
    mocks.sessao = conta("wa_5511977770001@dz23.local");
    mocks.sair.mockResolvedValueOnce({ error: new Error("rede") });
    render(<Pagina />);
    const botao = await screen.findByRole("button", { name: "Usar outra conta" });
    fireEvent.click(botao);
    await waitFor(() => expect((botao as HTMLButtonElement).disabled).toBe(false));
    expect(mocks.navegar).not.toHaveBeenCalled();
  });

  it("conta com e-mail confirmado: o formulário de sempre", async () => {
    mocks.sessao = conta("ana@exemplo.test");
    render(<Pagina />);
    expect(await screen.findByText("Crie sua empresa")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(AVISO)).toBeNull());
  });
});
