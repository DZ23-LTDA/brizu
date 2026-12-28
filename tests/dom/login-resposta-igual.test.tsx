import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";

/**
 * Item 1 da lista da dona: entrada, cadastro, link de acesso e senha nova dizem a mesma coisa para quem tem e para quem
 * não tem conta. As respostas simuladas são as do GoTrue v2.197 (signup.go, recover.go, magic_link.go, token.go).
 */
const auth = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  signInWithOtp: vi.fn(),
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

type Caminho = keyof typeof auth;
const BOTAO: Record<Caminho, string> = {
  signInWithPassword: "Entrar",
  signUp: "Criar conta",
  resetPasswordForEmail: "Esqueceu a senha?",
  signInWithOtp: "Entrar com link mágico",
};

/** Tudo o que a pessoa lê depois da resposta: avisos e o texto fixo da tela. */
async function oQueSeLe(caminho: Caminho, resposta: unknown) {
  vi.clearAllMocks();
  auth[caminho].mockResolvedValueOnce(resposta);
  const pessoa = userEvent.setup();
  const { container } = render(<Pagina />);
  if (caminho === "signUp") {
    await pessoa.click(screen.getByRole("button", { name: "Cadastre sua empresa" }));
  }
  await pessoa.type(screen.getByLabelText("E-mail"), "ana@exemplo.test");
  if (caminho === "signUp" || caminho === "signInWithPassword") {
    await pessoa.type(screen.getByLabelText("Senha"), "uma-senha-longa-1");
  }
  await pessoa.click(screen.getByRole("button", { name: BOTAO[caminho] }));
  const chamados = () =>
    [toast.success, toast.error, toast.warning].map((f) => vi.mocked(f).mock.calls);
  await waitFor(() => expect(chamados().flat()).toHaveLength(1));
  const lido = { avisos: chamados(), tela: container.textContent };
  cleanup();
  return lido;
}

const erro = (code: string, status = 400) => ({ data: {}, error: { code, status, message: code } });
const NOVA = { data: { session: null, user: { identities: [{ id: "1" }] } }, error: null };
const REPETIDA = { data: { session: null, user: { identities: [] } }, error: null };
const ENVIADO = { data: {}, error: null };

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("a tela não conta se o e-mail tem conta", () => {
  it.each<[string, Caminho, unknown, unknown]>([
    [
      "entrar: conta suspensa",
      "signInWithPassword",
      erro("invalid_credentials"),
      erro("user_banned"),
    ],
    ["cadastro: e-mail já usado", "signUp", NOVA, REPETIDA],
    ["cadastro: e-mail já usado, dito com erro", "signUp", NOVA, erro("user_already_exists", 422)],
    [
      "cadastro: repetido antes de confirmar",
      "signUp",
      NOVA,
      erro("over_email_send_rate_limit", 429),
    ],
    ["cadastro: o envio falhou", "signUp", REPETIDA, erro("unexpected_failure", 500)],
    [
      "senha nova: pedida duas vezes",
      "resetPasswordForEmail",
      ENVIADO,
      erro("over_email_send_rate_limit", 429),
    ],
    [
      "senha nova: o envio falhou",
      "resetPasswordForEmail",
      ENVIADO,
      erro("unexpected_failure", 500),
    ],
    [
      "link de acesso: pedido duas vezes",
      "signInWithOtp",
      ENVIADO,
      erro("over_email_send_rate_limit", 429),
    ],
    ["link de acesso: cadastro desligado", "signInWithOtp", ENVIADO, erro("signup_disabled", 422)],
    ["código que o Auth criar amanhã", "resetPasswordForEmail", ENVIADO, erro("codigo_novo", 400)],
  ])(
    "%s",
    async (_nome, caminho, semConta, comConta) => {
      expect(await oQueSeLe(caminho, comConta)).toEqual(await oQueSeLe(caminho, semConta));
    },
    40_000,
  );

  // o que vale para todo mundo continua dito: calar aqui deixaria a pessoa esperando um e-mail que não vem
  it.each<[Caminho, unknown]>([
    ["signUp", erro("weak_password", 422)],
    ["signUp", erro("signup_disabled", 422)],
    ["resetPasswordForEmail", erro("over_request_rate_limit", 429)],
    ["signInWithOtp", { data: {}, error: { name: "AuthRetryableFetchError", message: "rede" } }],
    ["signInWithOtp", { data: {}, error: { name: "AuthUnknownError", message: "resposta" } }],
  ])(
    "%s: erro que não depende da conta aparece",
    async (caminho, resposta) => {
      const { avisos } = await oQueSeLe(caminho, resposta);
      expect(avisos[1]).toHaveLength(1);
    },
    40_000,
  );
});

describe("o mínimo de senha vale para a conta nova, não para quem já tem", () => {
  async function enviar(caminho: "signUp" | "signInWithPassword", senha: string) {
    auth[caminho].mockResolvedValueOnce(erro("invalid_credentials"));
    const pessoa = userEvent.setup();
    render(<Pagina />);
    if (caminho === "signUp") {
      await pessoa.click(screen.getByRole("button", { name: "Cadastre sua empresa" }));
    }
    await pessoa.type(screen.getByLabelText("E-mail"), "ana@exemplo.test");
    await pessoa.type(screen.getByLabelText("Senha"), senha);
    await pessoa.click(screen.getByRole("button", { name: BOTAO[caminho] }));
  }

  it("cadastro com 7 é recusado na tela", async () => {
    await enviar("signUp", "1234567");
    expect(await screen.findByText("Use pelo menos 8 caracteres.")).toBeTruthy();
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it("voltar do cadastro para a entrada tira o mínimo de 8", async () => {
    auth.signInWithPassword.mockResolvedValueOnce(erro("invalid_credentials"));
    const pessoa = userEvent.setup();
    render(<Pagina />);
    await pessoa.click(screen.getByRole("button", { name: "Cadastre sua empresa" }));
    await pessoa.click(screen.getByRole("button", { name: "Acesse agora" }));
    await pessoa.type(screen.getByLabelText("E-mail"), "ana@exemplo.test");
    await pessoa.type(screen.getByLabelText("Senha"), "123456");
    await pessoa.click(screen.getByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(auth.signInWithPassword).toHaveBeenCalledOnce());
  });

  it.each(["123456", "1234567"])(
    "entrada com a senha antiga %s segue para o Auth",
    async (senha) => {
      await enviar("signInWithPassword", senha);
      await waitFor(() => expect(auth.signInWithPassword).toHaveBeenCalledOnce());
    },
  );
});
