import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R64-A, commit 3. O ataque: com a sessão de outra pessoa aberta (aparelho esquecido, sessão roubada),
 * trocar a senha e ficar com a conta. Agora pede login recente; o link do e-mail continua funcionando.
 */
const auth = vi.hoisted(() => ({
  sessao: null as { access_token: string } | null,
  evento: undefined as ((e: string, s: unknown) => void) | undefined,
  updateUser: vi.fn(),
  signOut: vi.fn(),
  vazada: vi.fn(),
  navegar: vi.fn(),
  erro: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
  useNavigate: () => auth.navegar,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: auth.sessao } }),
      onAuthStateChange: (ouvir: (e: string, s: unknown) => void) => {
        auth.evento = ouvir;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      updateUser: auth.updateUser,
      signOut: auth.signOut,
    },
  },
}));
vi.mock("@/lib/conta/senha-vazada", () => ({
  MENSAGEM_SENHA_VAZADA: "vazada",
  senhaVazada: auth.vazada,
}));
vi.mock("@/components/conta/cartao-passkeys", () => ({
  CartaoPasskeys: () => <section aria-label="Passkeys da conta" />,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: auth.erro } }));

const { Route } = await import("@/routes/reset-password");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

/** token como o do Auth: só o conteúdo importa para a tela */
function tokenDeLogin(minutosAtras: number, metodo = "password", sessao = "s1") {
  const conteudo = {
    session_id: sessao,
    amr: [{ method: metodo, timestamp: Math.floor(Date.now() / 1000) - minutosAtras * 60 }],
  };
  return { access_token: `x.${btoa(JSON.stringify(conteudo)).replace(/=+$/, "")}.y` };
}
async function digitarEEnviar() {
  fireEvent.change(await screen.findByLabelText("Nova senha"), {
    target: { value: "Senha-nova-1" },
  });
  fireEvent.change(screen.getByLabelText("Confirmar nova senha"), {
    target: { value: "Senha-nova-1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Atualizar senha" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.sessao = null;
  auth.updateUser.mockResolvedValue({ error: null });
  auth.signOut.mockResolvedValue({ error: null });
  auth.vazada.mockResolvedValue(false);
});
afterEach(cleanup);

describe("trocar a senha com a sessão aberta", () => {
  it("ataque: sessão antiga não mostra o formulário; entrar de novo sai daqui e volta", async () => {
    auth.sessao = tokenDeLogin(60);
    render(<Pagina />);
    fireEvent.click(await screen.findByRole("button", { name: "Entrar de novo" }));
    expect(screen.queryByLabelText("Nova senha")).toBeNull();
    await waitFor(() => expect(auth.navegar).toHaveBeenCalled());
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(auth.navegar.mock.calls[0]![0].search.redirect).toBe("/reset-password");
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("ataque: tela esquecida aberta. O login venceu antes do envio: não troca", async () => {
    auth.sessao = tokenDeLogin(1);
    render(<Pagina />);
    await screen.findByLabelText("Nova senha");
    auth.sessao = tokenDeLogin(16);
    await digitarEEnviar();
    expect(await screen.findByRole("button", { name: "Entrar de novo" })).toBeTruthy();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("login recente: troca, sai dos outros aparelhos e mostra as passkeys", async () => {
    auth.sessao = tokenDeLogin(2);
    render(<Pagina />);
    await digitarEEnviar();
    expect(await screen.findByLabelText("Passkeys da conta")).toBeTruthy();
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "Senha-nova-1" });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "others" });
    expect(screen.getByRole("status").textContent).toMatch(/saiu dos outros aparelhos/);
  });

  it("link de recuperação: funciona sem pedir login, mesmo com a sessão contando como antiga", async () => {
    auth.sessao = tokenDeLogin(30, "otp");
    render(<Pagina />);
    auth.evento?.("PASSWORD_RECOVERY", auth.sessao);
    await digitarEEnviar();
    await waitFor(() => expect(auth.updateUser).toHaveBeenCalledTimes(1));
  });

  it("ataque: o link abriu a tela, mas depois outra sessão, antiga, tomou o lugar: não troca", async () => {
    auth.sessao = tokenDeLogin(30, "otp");
    render(<Pagina />);
    auth.evento?.("PASSWORD_RECOVERY", auth.sessao);
    await screen.findByLabelText("Nova senha");
    auth.sessao = tokenDeLogin(60, "password", "s2");
    await digitarEEnviar();
    expect(await screen.findByRole("button", { name: "Entrar de novo" })).toBeTruthy();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("senha vazada: recusa antes de trocar", async () => {
    auth.sessao = tokenDeLogin(2);
    auth.vazada.mockResolvedValue(true);
    render(<Pagina />);
    await digitarEEnviar();
    await waitFor(() => expect(auth.erro).toHaveBeenCalledWith("vazada"));
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("não conseguiu sair dos outros aparelhos: diz isso, sem prometer", async () => {
    auth.sessao = tokenDeLogin(2);
    auth.signOut.mockRejectedValue(new Error("sem rede"));
    render(<Pagina />);
    await digitarEEnviar();
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/Não conseguimos sair dos outros/),
    );
    auth.signOut.mockResolvedValue({ error: null });
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/saiu dos outros aparelhos/),
    );
  });
});
