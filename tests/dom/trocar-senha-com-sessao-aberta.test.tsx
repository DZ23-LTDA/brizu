import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, type ComponentType, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R64-A, commit 3. O ataque: com a sessão de outra pessoa aberta (aparelho esquecido, sessão roubada),
 * trocar a senha e ficar com a conta. Agora pede login recente; o link do e-mail continua funcionando.
 */
const auth = vi.hoisted(() => ({
  sessao: null as { access_token: string; user: { id: string; email: string } } | null,
  evento: undefined as ((e: string, s: unknown) => void) | undefined,
  updateUser: vi.fn(),
  pedirLink: vi.fn(),
  captcha: false,
  signOut: vi.fn(),
  vazada: vi.fn(),
  navegar: vi.fn(),
  erro: vi.fn(),
  busca: {} as { nova?: true },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes, useSearch: () => auth.busca }),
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
      resetPasswordForEmail: auth.pedirLink,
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
vi.mock("@/components/conta/acessos-do-suporte", () => ({
  AcessosDoSuporte: () => <section aria-label="Suporte na conta agora" />,
}));
vi.mock("@/components/turnstile-widget", async () => {
  const { useEffect } = await import("react");
  return {
    TurnstileWidget: ({ onAtivo }: { onAtivo: (ativo: boolean) => void }) => {
      useEffect(() => onAtivo(auth.captcha), [onAtivo]);
      return null;
    },
  };
});
const liberar = vi.hoisted(() =>
  vi.fn<(tipo: string, valor?: string) => Promise<{ situacao: string; segredo?: string }>>(
    async () => ({ situacao: "pode" }),
  ),
);
vi.mock("@/lib/conta/liberar-credencial", () => ({
  avisoDaLiberacao: (s: string) => (s === "aguarde" ? "aguarde" : "não conferiu"),
  liberarCredencial: liberar,
}));
vi.mock("@/components/auth/confirmar-segundo-fator", () => ({
  ConfirmarSegundoFator: ({ aberto, onPronto }: { aberto: boolean; onPronto: () => void }) =>
    aberto ? (
      <button type="button" onClick={onPronto}>
        Verificar código
      </button>
    ) : null,
}));
vi.mock("@/components/conta/faixa-de-resgate", () => ({
  FaixaDeResgate: ({ userId }: { userId: string }) => <p>resgates de {userId}</p>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: auth.erro } }));

const { Route } = await import("@/routes/reset-password");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

const { guardarSessaoDoLink } = await import("@/lib/conta/sessao-do-link");

/** token como o do Auth: só o conteúdo importa para a tela */
function tokenDeLogin(minutosAtras: number, metodo = "password", sessao = "s1") {
  const conteudo = {
    session_id: sessao,
    amr: [{ method: metodo, timestamp: Math.floor(Date.now() / 1000) - minutosAtras * 60 }],
  };
  return {
    access_token: `x.${btoa(JSON.stringify(conteudo)).replace(/=+$/, "")}.y`,
    user: { id: "u1", email: "dona@exemplo.test" },
  };
}
async function digitarEEnviar(senhaAtual?: string) {
  fireEvent.change(await screen.findByLabelText("Nova senha"), {
    target: { value: "Senha-nova-1" },
  });
  fireEvent.change(screen.getByLabelText("Confirmar nova senha"), {
    target: { value: "Senha-nova-1" },
  });
  if (senhaAtual)
    fireEvent.change(screen.getByLabelText("Senha atual"), { target: { value: senhaAtual } });
  fireEvent.click(screen.getByRole("button", { name: "Atualizar senha" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.sessao = null;
  auth.busca = {};
  guardarSessaoDoLink(undefined);
  auth.captcha = false;
  auth.pedirLink.mockResolvedValue({ error: null });
  auth.updateUser.mockResolvedValue({ error: null });
  auth.signOut.mockResolvedValue({ error: null });
  auth.vazada.mockResolvedValue(false);
});
afterEach(cleanup);

describe("trocar a senha com a sessão aberta", () => {
  it("com recuperação da conta em andamento, a página avisa: o Auth vai recusar a troca", async () => {
    auth.sessao = tokenDeLogin(1);
    render(<Pagina />);
    expect(await screen.findByText("resgates de u1")).toBeTruthy();
  });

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

  it.each([
    ["", (tela: ReactNode) => tela],
    [", com a montagem dupla do React", (tela: ReactNode) => <StrictMode>{tela}</StrictMode>],
  ])("veio do toque no link há 20 minutos: troca, sem entrar de novo%s", async (_nome, em) => {
    // o aviso PASSWORD_RECOVERY saiu na tela anterior, antes de esta montar
    auth.sessao = tokenDeLogin(20, "otp", "do-link");
    guardarSessaoDoLink(auth.sessao.access_token);
    render(em(<Pagina />));
    await digitarEEnviar();
    await waitFor(() => expect(auth.updateUser).toHaveBeenCalledWith({ password: "Senha-nova-1" }));
    expect(screen.queryByRole("button", { name: "Entrar de novo" })).toBeNull();
  });

  it("ataque: a dispensa do link acaba quando a pessoa sai da tela", async () => {
    auth.sessao = tokenDeLogin(20, "otp", "do-link");
    guardarSessaoDoLink(auth.sessao.access_token);
    const tela = render(<Pagina />);
    await screen.findByLabelText("Nova senha");
    tela.unmount();
    render(<Pagina />);
    expect(await screen.findByRole("button", { name: "Entrar de novo" })).toBeTruthy();
  });

  it("ataque: a dispensa do link não vale para outra sessão neste navegador", async () => {
    guardarSessaoDoLink(tokenDeLogin(20, "otp", "do-link").access_token);
    auth.sessao = tokenDeLogin(20, "otp", "outra");
    render(<Pagina />);
    expect(await screen.findByRole("button", { name: "Entrar de novo" })).toBeTruthy();
    expect(screen.queryByLabelText("Nova senha")).toBeNull();
  });

  it("ataque: tela esquecida aberta. O login venceu antes do envio: não troca", async () => {
    auth.sessao = tokenDeLogin(1);
    render(<Pagina />);
    await screen.findByLabelText("Nova senha");
    auth.sessao = tokenDeLogin(16);
    await digitarEEnviar("Senha-antiga-1");
    expect(await screen.findByRole("button", { name: "Entrar de novo" })).toBeTruthy();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("login recente: troca, sai dos outros aparelhos e mostra as passkeys", async () => {
    auth.sessao = tokenDeLogin(2);
    render(<Pagina />);
    await digitarEEnviar("Senha-antiga-1");
    expect(await screen.findByLabelText("Passkeys da conta")).toBeTruthy();
    expect(auth.updateUser).toHaveBeenCalledWith({
      password: "Senha-nova-1",
      current_password: "Senha-antiga-1",
    });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "others" });
    expect(screen.getByRole("status").textContent).toMatch(/saiu dos outros aparelhos/);
  });

  it("link de recuperação: funciona sem pedir login, mesmo com a sessão contando como antiga", async () => {
    auth.sessao = tokenDeLogin(30, "otp");
    render(<Pagina />);
    auth.evento?.("PASSWORD_RECOVERY", auth.sessao);
    await digitarEEnviar();
    await waitFor(() => expect(auth.updateUser).toHaveBeenCalledWith({ password: "Senha-nova-1" }));
  });

  it("o segundo fator saiu na recuperação: a senha antiga não vale mais, e a tela não a pede (3577)", async () => {
    auth.busca = { nova: true };
    auth.sessao = tokenDeLogin(1);
    render(<Pagina />);
    expect(await screen.findByText(/Quem tiver a antiga não entra mais/)).toBeTruthy();
    await digitarEEnviar();
    await waitFor(() => expect(auth.updateUser).toHaveBeenCalledWith({ password: "Senha-nova-1" }));
  });

  it("ataque: abrir a tela com esse endereço não dispensa a senha atual, que o Auth cobra", async () => {
    auth.busca = { nova: true };
    auth.sessao = tokenDeLogin(1);
    auth.updateUser.mockResolvedValue({ error: { code: "current_password_required" } });
    render(<Pagina />);
    await digitarEEnviar();
    expect(await screen.findByLabelText("Senha atual")).toBeTruthy();
    expect(screen.queryByText("Senha alterada com sucesso!")).toBeNull();
  });

  it("ataque: aparelho com a conta aberta há pouco. Sem a senha atual, ou com ela errada, não troca", async () => {
    auth.sessao = tokenDeLogin(2);
    auth.updateUser.mockResolvedValue({ error: { code: "current_password_invalid" } });
    render(<Pagina />);
    await digitarEEnviar();
    await digitarEEnviar("chute");
    await waitFor(() => expect(auth.erro).toHaveBeenCalledWith("A senha atual não confere."));
    // só o segundo envio, com a senha errada, chegou ao Auth
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Senha alterada com sucesso!")).toBeNull();
  });

  it("entra só pelo Google e nunca criou senha: recebe ali mesmo o link para criar, no e-mail da conta", async () => {
    auth.sessao = tokenDeLogin(2, "oauth");
    render(<Pagina />);
    fireEvent.click(await screen.findByRole("button", { name: /Não tenho ou não lembro/ }));
    expect(screen.queryByLabelText("Senha atual")).toBeNull();
    auth.pedirLink.mockResolvedValueOnce({ error: { code: "over_email_send_rate_limit" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar o link por e-mail" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Já enviamos um e-mail há pouco/,
    );
    fireEvent.click(screen.getByRole("button", { name: "Enviar o link por e-mail" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/dona@exemplo\.test/);
    expect(auth.pedirLink).toHaveBeenLastCalledWith("dona@exemplo.test", {
      redirectTo: expect.stringMatching(/\/reset-password$/),
      captchaToken: undefined,
    });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("conta que só tem WhatsApp: não promete e-mail ao endereço interno, manda entrar pelo código", async () => {
    auth.sessao = tokenDeLogin(2);
    auth.sessao.user.email = "wa_5511900000000@dz23.local";
    render(<Pagina />);
    fireEvent.click(await screen.findByRole("button", { name: /Não tenho ou não lembro/ }));
    expect(screen.getByRole("alert").textContent).toMatch(/código do WhatsApp/);
    expect(screen.queryByRole("button", { name: "Enviar o link por e-mail" })).toBeNull();
    expect(screen.queryByText(/dz23\.local/)).toBeNull();
  });

  it("captcha ligado: sem o token o link não é pedido", async () => {
    auth.captcha = true;
    auth.sessao = tokenDeLogin(2, "oauth");
    render(<Pagina />);
    fireEvent.click(await screen.findByRole("button", { name: /Não tenho ou não lembro/ }));
    fireEvent.click(screen.getByRole("button", { name: "Enviar o link por e-mail" }));
    expect(screen.getByRole("alert").textContent).toMatch(/não é um robô/);
    expect(auth.pedirLink).not.toHaveBeenCalled();
  });

  it("o Auth pede a senha atual mesmo na sessão de link: o campo aparece", async () => {
    auth.sessao = tokenDeLogin(2, "otp");
    auth.updateUser.mockResolvedValue({ error: { code: "current_password_required" } });
    render(<Pagina />);
    await screen.findByLabelText("Nova senha");
    expect(screen.queryByLabelText("Senha atual")).toBeNull();
    await digitarEEnviar();
    expect(await screen.findByLabelText("Senha atual")).toBeTruthy();
  });

  it.each([
    ["o banco pede a conferência", () => liberar.mockResolvedValueOnce({ situacao: "confirmar" })],
    [
      "o Auth pede o código do aplicativo",
      () => auth.updateUser.mockResolvedValueOnce({ error: { code: "insufficient_aal" } }),
    ],
  ])("conta com segundo fator, %s: confirma e troca, sem digitar de novo", async (_caso, armar) => {
    auth.sessao = tokenDeLogin(2, "otp");
    armar();
    render(<Pagina />);
    await digitarEEnviar();
    const verificar = await screen.findByRole("button", { name: "Verificar código" });
    expect(screen.getByLabelText<HTMLInputElement>("Nova senha").value).toBe("Senha-nova-1");
    fireEvent.click(verificar);
    expect(await screen.findByText("Senha alterada com sucesso!")).toBeTruthy();
    expect(auth.updateUser).toHaveBeenLastCalledWith({ password: "Senha-nova-1" });
  });

  it("conta com segundo fator: o segredo vai na mesma chamada da senha", async () => {
    auth.sessao = tokenDeLogin(2, "otp");
    liberar.mockResolvedValueOnce({ situacao: "pode", segredo: "s3" });
    render(<Pagina />);
    await digitarEEnviar();
    expect(await screen.findByText("Senha alterada com sucesso!")).toBeTruthy();
    expect(liberar).toHaveBeenLastCalledWith("senha");
    expect(auth.updateUser).toHaveBeenCalledWith({
      password: "Senha-nova-1",
      data: { brizu_liberacao: "s3" },
    });
  });

  it.each([
    ["sem resposta do banco", "sem-resposta", "não conferiu"],
    ["o e-mail acabou de ser concluído", "aguarde", "aguarde"],
  ])("%s: não chama o Auth e diz o que fazer", async (_n, situacao, aviso) => {
    auth.sessao = tokenDeLogin(2, "otp");
    liberar.mockResolvedValueOnce({ situacao });
    render(<Pagina />);
    await digitarEEnviar();
    await waitFor(() => expect(auth.erro).toHaveBeenCalledWith(aviso));
    expect(auth.updateUser).not.toHaveBeenCalled();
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

  it("o Auth recusou sem dizer por quê: a tela confere se é o suporte que está na conta", async () => {
    auth.sessao = tokenDeLogin(2, "otp");
    auth.updateUser.mockResolvedValue({ error: { status: 500, code: "unexpected_failure" } });
    render(<Pagina />);
    await screen.findByLabelText("Nova senha");
    expect(screen.queryByLabelText("Suporte na conta agora")).toBeNull();
    await digitarEEnviar();
    expect(await screen.findByLabelText("Suporte na conta agora")).toBeTruthy();
  });

  it("senha vazada: recusa antes de trocar", async () => {
    auth.sessao = tokenDeLogin(2);
    auth.vazada.mockResolvedValue(true);
    render(<Pagina />);
    await digitarEEnviar("Senha-antiga-1");
    await waitFor(() => expect(auth.erro).toHaveBeenCalledWith("vazada"));
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("não conseguiu sair dos outros aparelhos: diz isso, sem prometer", async () => {
    auth.sessao = tokenDeLogin(2);
    auth.signOut.mockRejectedValue(new Error("sem rede"));
    render(<Pagina />);
    await digitarEEnviar("Senha-antiga-1");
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
