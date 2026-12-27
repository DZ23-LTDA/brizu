import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 3377: o código do WhatsApp não abre a conta de quem administra; a tela leva ao e-mail e senha. */
const mocks = vi.hoisted(() => ({ verificar: vi.fn(), abrirSessao: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      setSession: mocks.abrirSessao,
      getSession: () => Promise.resolve({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes, useSearch: () => ({}) }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: ReactNode }) => <a href="#x">{children}</a>,
}));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: <T,>(fn: T) => fn,
}));
vi.mock("@/lib/conta/auth-otp.functions", () => ({
  sendWhatsAppOtp: vi.fn(async () => ({ ok: true })),
  verifyWhatsAppOtp: mocks.verificar,
  confirmarEntradaPorEmail: vi.fn(),
  comecarContaVazia: vi.fn(),
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/hooks/use-passkey", () => ({
  usePasskey: () => ({ signIn: vi.fn() }),
  usePasskeySupport: () => ({ supported: false, platform: false }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const { toast } = await import("sonner");
const { Route } = await import("@/routes/login");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;
const AVISO = "Por segurança, quem administra um estabelecimento entra com e-mail e senha.";

async function entrarComCodigo() {
  const pessoa = userEvent.setup();
  render(<Pagina />);
  await pessoa.click(screen.getByRole("button", { name: /WhatsApp/ }));
  await pessoa.type(screen.getByLabelText("Número do WhatsApp"), "11977770001");
  await pessoa.click(screen.getByRole("button", { name: "Enviar código" }));
  await pessoa.type(await screen.findByLabelText("Código de 6 dígitos"), "123456");
  await pessoa.click(screen.getByRole("button", { name: "Verificar e acessar" }));
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("código do WhatsApp de quem administra", () => {
  it("volta ao e-mail e senha com o motivo na tela, sem abrir sessão", async () => {
    mocks.verificar.mockResolvedValue({ ok: false, code: "CONTA_COM_PAPEL", error: AVISO });
    await entrarComCodigo();
    expect((await screen.findByRole("alert")).textContent).toBe(AVISO);
    expect(screen.getByLabelText("E-mail")).toBeTruthy();
    expect(mocks.abrirSessao).not.toHaveBeenCalled();
  });

  it("código errado continua na tela do código, sem o aviso", async () => {
    mocks.verificar.mockResolvedValue({ ok: false, error: "código inválido" });
    await entrarComCodigo();
    expect(toast.error).toHaveBeenCalled();
    expect(screen.queryByText(AVISO)).toBeNull();
    expect(screen.getByLabelText("Código de 6 dígitos")).toBeTruthy();
  });
});
