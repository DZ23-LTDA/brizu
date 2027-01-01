import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";

/* Quando o login conta "começou o cadastro" (20261124003775): só quem veio cadastrar o negócio, no primeiro toque. */
const tela = vi.hoisted(() => ({ busca: {} as { cadastro?: boolean }, contar: vi.fn() }));
vi.mock("@/lib/medicao/passos-do-site", () => ({ contarPassoDoSite: tela.contar }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      signInWithOAuth: async () => ({ data: { url: "https://provedor.exemplo" }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes, useSearch: () => tela.busca }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: ReactNode }) => <a href="#x">{children}</a>,
}));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: <T,>(fn: T) => fn,
}));
vi.mock("@/lib/conta/auth-otp.functions", () => ({
  sendWhatsAppOtp: vi.fn(),
  verifyWhatsAppOtp: vi.fn(),
  confirmarEntradaPorEmail: vi.fn(),
  comecarContaVazia: vi.fn(),
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/hooks/use-passkey", () => ({
  usePasskey: () => ({ signIn: vi.fn() }),
  usePasskeySupport: () => ({ supported: false, platform: false }),
}));

const { Route } = await import("@/routes/login");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

// a caixa de marcar (Radix) mede o próprio tamanho
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

beforeEach(() => {
  tela.contar.mockClear();
  tela.busca = { cadastro: true };
});
afterEach(cleanup);
afterAll(() => vi.unstubAllGlobals());

describe("login: começo do cadastro", () => {
  it("abrir a página não conta; digitar conta, sem levar o que foi digitado", async () => {
    render(<Pagina />);
    expect(tela.contar).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("E-mail"), "a");
    expect(tela.contar.mock.calls).toEqual([["cadastro"]]);
  });

  it.each(["Google", "Apple", "WhatsApp"])("cadastrar pelo %s conta", async (nome) => {
    render(<Pagina />);
    await userEvent.click(screen.getByRole("button", { name: new RegExp(nome) }));
    expect(tela.contar.mock.calls).toEqual([["cadastro"]]);
  });

  it("quem vem entrar não conta", async () => {
    tela.busca = {};
    render(<Pagina />);
    await userEvent.type(screen.getByLabelText("E-mail"), "a");
    await userEvent.click(screen.getByRole("button", { name: /Google/ }));
    expect(tela.contar).not.toHaveBeenCalled();
  });

  it("quem trocou para entrar também não", async () => {
    render(<Pagina />);
    await userEvent.click(screen.getByRole("button", { name: "Acesse agora" }));
    await userEvent.type(screen.getByLabelText("E-mail"), "a");
    expect(tela.contar).not.toHaveBeenCalled();
  });
});
