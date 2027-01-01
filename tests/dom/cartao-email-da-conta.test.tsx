import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 3378: quem entra só pelo WhatsApp põe e-mail e senha na mesma conta. */
const m = vi.hoisted(() => ({
  user: null as unknown,
  pedir: vi.fn(),
  confirmar: vi.fn(),
  vazada: vi.fn(async () => false),
  sair: vi.fn(async () => ({ error: null })),
  navegar: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: m.user }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { signOut: m.sair } } }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => m.navegar }));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: <T,>(fn: T) => fn,
}));
vi.mock("@/lib/conta/email-da-conta.functions", () => ({
  pedirEmailDaConta: m.pedir,
  confirmarEmailDaConta: m.confirmar,
}));
vi.mock("@/lib/conta/senha-vazada", () => ({
  MENSAGEM_SENHA_VAZADA: "vazada",
  senhaVazada: m.vazada,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { CartaoEmailDaConta } = await import("@/components/conta/cartao-email-da-conta");
const WA = { email: "wa_5511977770001@dz23.local", email_confirmed_at: "2026-01-01T00:00:00Z" };

// o segredo deste navegador vai junto (3447)
const APARELHO = expect.stringMatching(/^[0-9a-f]{64}$/);

async function ateOCodigo() {
  render(<CartaoEmailDaConta />);
  fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "ana@exemplo.test" } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar código" }));
  fireEvent.change(await screen.findByLabelText("Código de 6 números"), {
    target: { value: "12a3456" },
  });
  fireEvent.change(screen.getByLabelText("Senha nova"), { target: { value: "uma-senha-1" } });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.user = WA;
  m.pedir.mockResolvedValue({ ok: true });
  m.confirmar.mockResolvedValue({ ok: true });
  m.vazada.mockResolvedValue(false);
});
afterEach(cleanup);

describe("e-mail e senha na conta do WhatsApp", () => {
  it("quem já tem e-mail verdadeiro não vê o cartão", () => {
    m.user = { email: "ana@exemplo.test", email_confirmed_at: "2026-01-01T00:00:00Z" };
    const { container } = render(<CartaoEmailDaConta />);
    expect(container.textContent).toBe("");
  });

  it("caminho inteiro: código, senha, e a pessoa entra de novo com eles", async () => {
    await ateOCodigo();
    expect(m.pedir).toHaveBeenCalledWith({
      data: { email: "ana@exemplo.test", aparelho: APARELHO },
    });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(m.navegar).toHaveBeenCalledWith({
        to: "/login",
        search: { redirect: "/app/perfil" },
      }),
    );
    expect(m.confirmar).toHaveBeenCalledWith({
      data: { prova: { codigo: "123456" }, senha: "uma-senha-1", aparelho: APARELHO },
    });
    expect(m.sair).toHaveBeenCalledWith({ scope: "local" });
  });

  it("código recusado: diz o motivo e continua na tela, sem sair da conta", async () => {
    m.confirmar.mockResolvedValue({ ok: false, mensagem: "Código errado ou vencido." });
    await ateOCodigo();
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Código errado ou vencido.");
    expect(m.sair).not.toHaveBeenCalled();
    expect(m.navegar).not.toHaveBeenCalled();
  });

  it("senha vazada não chega ao servidor", async () => {
    m.vazada.mockResolvedValue(true);
    await ateOCodigo();
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect((await screen.findByRole("alert")).textContent).toBe("vazada");
    expect(m.confirmar).not.toHaveBeenCalled();
  });

  it("servidor fora: avisa e deixa tentar de novo", async () => {
    m.pedir.mockRejectedValueOnce(new Error("rede"));
    render(<CartaoEmailDaConta />);
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "ana@exemplo.test" } });
    const botao = screen.getByRole("button", { name: "Enviar código" });
    fireEvent.click(botao);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((botao as HTMLButtonElement).disabled).toBe(false);
  });
});
