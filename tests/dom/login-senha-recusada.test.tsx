import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";

/**
 * R19a: quem confirmou o cadastro em outro aparelho pode ter perdido a senha.
 * A senha recusada mostra o caminho de recuperação, igual para qualquer conta.
 */
const auth = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signUp: vi.fn(async () => ({ data: { session: null }, error: null })),
  resetPasswordForEmail: vi.fn(async () => ({ error: null })),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      ...auth,
      getSession: () => Promise.resolve({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  },
}));
const navegar = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes, useSearch: () => ({}) }),
  useNavigate: () => navegar,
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
const vazada = vi.hoisted(() => vi.fn(async () => false));
vi.mock("@/lib/conta/senha-vazada", () => ({
  MENSAGEM_SENHA_VAZADA: "vazada",
  senhaVazada: vazada,
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

const { toast } = await import("sonner");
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

const AVISO = /Confirmou o cadastro em outro aparelho/;

async function tentarEntrar(code: string, message = code) {
  auth.signInWithPassword.mockResolvedValueOnce({ data: {}, error: { code, message } });
  const pessoa = userEvent.setup();
  render(<Pagina />);
  await pessoa.type(screen.getByLabelText("E-mail"), "ana@exemplo.test");
  await pessoa.type(screen.getByLabelText("Senha"), "senha-errada");
  await pessoa.click(screen.getByRole("button", { name: "Entrar" }));
  await waitFor(() => expect(auth.signInWithPassword).toHaveBeenCalled());
  return pessoa;
}

describe("login: senha recusada", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it("mostra o aviso numa região anunciada e o botão pede a recuperação", async () => {
    const pessoa = await tentarEntrar("invalid_credentials");
    expect(screen.getByRole("status").textContent).toMatch(AVISO);
    await pessoa.click(screen.getByRole("button", { name: "Esqueci minha senha" }));
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith(
      "ana@exemplo.test",
      expect.objectContaining({ redirectTo: expect.stringContaining("/reset-password") }),
    );
  });

  it("some ao trocar para o cadastro e não volta", async () => {
    const pessoa = await tentarEntrar("invalid_credentials");
    await pessoa.click(screen.getByRole("button", { name: "Cadastre sua empresa" }));
    expect(screen.queryByText(AVISO)).toBeNull();
    await pessoa.click(screen.getByRole("button", { name: "Acesse agora" }));
    expect(screen.queryByText(AVISO)).toBeNull();
  });

  it("some ao editar o e-mail", async () => {
    const pessoa = await tentarEntrar("invalid_credentials");
    await pessoa.type(screen.getByLabelText("E-mail"), "x");
    expect(screen.queryByText(AVISO)).toBeNull();
  });

  it("resposta atrasada de um e-mail já trocado não abre o aviso", async () => {
    let responder = (_: unknown) => {};
    auth.signInWithPassword.mockReturnValueOnce(new Promise((ok) => (responder = ok)));
    const pessoa = userEvent.setup();
    render(<Pagina />);
    await pessoa.type(screen.getByLabelText("E-mail"), "ana@exemplo.test");
    await pessoa.type(screen.getByLabelText("Senha"), "senha-errada");
    await pessoa.click(screen.getByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(auth.signInWithPassword).toHaveBeenCalled());
    await pessoa.type(screen.getByLabelText("E-mail"), "x");
    await act(async () => responder({ data: {}, error: { code: "invalid_credentials" } }));
    expect(screen.queryByText(AVISO)).toBeNull();
  });

  it("editar e voltar ao mesmo e-mail também descarta a resposta atrasada", async () => {
    let responder = (_: unknown) => {};
    auth.signInWithPassword.mockReturnValueOnce(new Promise((ok) => (responder = ok)));
    const pessoa = userEvent.setup();
    render(<Pagina />);
    await pessoa.type(screen.getByLabelText("E-mail"), "ana@exemplo.test");
    await pessoa.type(screen.getByLabelText("Senha"), "senha-errada");
    await pessoa.click(screen.getByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(auth.signInWithPassword).toHaveBeenCalled());
    await pessoa.type(screen.getByLabelText("E-mail"), "x{Backspace}");
    await act(async () => responder({ data: {}, error: { code: "invalid_credentials" } }));
    expect(screen.queryByText(AVISO)).toBeNull();
  });

  it("editar só a senha mantém o aviso", async () => {
    const pessoa = await tentarEntrar("invalid_credentials");
    await pessoa.type(screen.getByLabelText("Senha"), "x");
    expect(screen.queryByText(AVISO)).not.toBeNull();
  });

  it("conta em recuperação: diz o que houve e quando tentar, sem o texto do Auth (3577)", async () => {
    await tentarEntrar("unexpected_failure", "Database error granting user");
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Há uma recuperação de senha em andamento nesta conta. Conclua por lá ou tente de novo em 30 minutos.",
      ),
    );
    expect(screen.queryByText(AVISO)).toBeNull();
  });

  it("outro erro de login não mostra o aviso", async () => {
    await tentarEntrar("over_request_rate_limit");
    expect(screen.queryByText(AVISO)).toBeNull();
  });
});

describe("cadastro: senha que já vazou (R64-A)", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  async function cadastrar() {
    const pessoa = userEvent.setup();
    render(<Pagina />);
    await pessoa.click(screen.getByRole("button", { name: "Cadastre sua empresa" }));
    await pessoa.type(screen.getByLabelText("E-mail"), "ana@exemplo.test");
    await pessoa.type(screen.getByLabelText("Senha"), "password1");
    const formulario = screen.getByLabelText("Senha").closest("form")!;
    await act(async () => formulario.requestSubmit());
  }

  it("recusa sem criar a conta", async () => {
    vazada.mockResolvedValueOnce(true);
    await cadastrar();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("vazada"));
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it("senha que não vazou segue para o cadastro", async () => {
    await cadastrar();
    await waitFor(() => expect(auth.signUp).toHaveBeenCalledTimes(1));
  });
});

describe("login com senha que já vazou", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // o e-mail lembrado de um teste já viria preenchido no outro
    localStorage.clear();
  });
  afterEach(cleanup);

  async function entrar() {
    auth.signInWithPassword.mockResolvedValueOnce({ data: { user: { id: "u1" } }, error: null });
    const pessoa = userEvent.setup();
    render(<Pagina />);
    await pessoa.type(screen.getByLabelText("E-mail"), "ana@exemplo.test");
    await pessoa.type(screen.getByLabelText("Senha"), "password1");
    await pessoa.click(screen.getByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(navegar).toHaveBeenCalledWith({ to: "/escolher-contexto" }));
  }

  it("entra sem esperar a conferência, e depois recebe só a sugestão de trocar", async () => {
    let responder = (_: boolean) => {};
    vazada.mockReturnValueOnce(new Promise((ok) => (responder = ok)));
    await entrar();
    expect(toast.warning).not.toHaveBeenCalled();
    await act(async () => responder(true));
    expect(toast.warning).toHaveBeenCalledTimes(1);
    const opcoes = vi.mocked(toast.warning).mock.calls[0]![1] as unknown as {
      action: { onClick: () => void };
    };
    opcoes.action.onClick();
    expect(navegar).toHaveBeenLastCalledWith({ to: "/reset-password" });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("senha que não vazou: nenhum aviso", async () => {
    await entrar();
    expect(vazada).toHaveBeenCalledWith("password1");
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("senha recusada pelo Auth não é conferida", async () => {
    await tentarEntrar("invalid_credentials");
    expect(vazada).not.toHaveBeenCalled();
  });
});
