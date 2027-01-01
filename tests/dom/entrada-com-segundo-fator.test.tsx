/** A segunda etapa da entrada: aplicativo, e-mail, recuperação e a pergunta "Perdeu o aparelho?". */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  situacao: vi.fn(),
  meu: vi.fn(),
  pedir: vi.fn(),
  email: vi.fn(),
  recuperar: vi.fn(),
  desligar: vi.fn(),
  saida: vi.fn(),
  codigoDaSaida: vi.fn(),
  sair: vi.fn(),
  signIn: vi.fn(),
  sessao: { access_token: "t" } as object | null,
  conferir: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/conta/segundo-fator.functions", () => ({
  situacaoDaEntrada: m.situacao,
  meuSegundoFator: m.meu,
  pedirCodigoDoSegundoFator: m.pedir,
  entrarComCodigoDoEmail: m.email,
  entrarComCodigoDeRecuperacao: m.recuperar,
  desligarFatorPerdido: m.desligar,
  minhaSaidaDoFator: m.saida,
  pedirCodigoDaSaida: m.codigoDaSaida,
  sairSemOAplicativo: m.sair,
}));
vi.mock("@/hooks/use-passkey", () => ({
  usePasskey: () => ({ signIn: m.signIn }),
  usePasskeySupport: () => ({ supported: true, platform: true }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: m.sessao } }),
      signOut: vi.fn(async () => ({})),
      mfa: {
        listFactors: async () => ({
          data: { totp: [{ id: "f1", status: "verified" }] },
          error: null,
        }),
        challengeAndVerify: m.conferir,
      },
    },
  },
}));

import { ConfirmarSegundoFator } from "@/components/auth/confirmar-segundo-fator";
import { EntradaComSegundoFator } from "@/components/auth/entrada-com-segundo-fator";

const pronto = vi.fn();
const abrir = () => render(<EntradaComSegundoFator onPronto={pronto} />);
const digitar = (rotulo: string, valor: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
const clicar = (nome: string) => fireEvent.click(screen.getByRole("button", { name: nome }));
/** O botão só acende depois de a tela receber o que foi digitado: antes disso o clique se perde. */
const clicarAceso = async (nome: string) => {
  await waitFor(() => expect(screen.getByRole("button", { name: nome })).toBeEnabled());
  clicar(nome);
};

beforeEach(() => {
  vi.clearAllMocks();
  m.sessao = { access_token: "t" };
  m.situacao.mockResolvedValue({ falta: true, fator: "aplicativo", email: "do***@x.com" });
  m.pedir.mockResolvedValue({ ok: true });
  m.conferir.mockResolvedValue({ error: null });
});
afterEach(() => cleanup());

describe("segunda etapa da entrada", () => {
  it("quem não deve nada passa direto, com ou sem sessão", async () => {
    m.situacao.mockResolvedValue({ falta: false });
    abrir();
    await waitFor(() => expect(pronto).toHaveBeenCalledTimes(1));
    cleanup();
    m.sessao = null;
    abrir();
    await waitFor(() => expect(pronto).toHaveBeenCalledTimes(2));
  });

  it("aplicativo: confere com o Auth; não manda nem oferece e-mail", async () => {
    abrir();
    await screen.findByLabelText("Código");
    expect(m.pedir).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Mandar outro código" })).toBeNull();
    digitar("Código", "123456");
    await clicarAceso("Entrar");
    await waitFor(() => expect(pronto).toHaveBeenCalled());
    expect(m.conferir).toHaveBeenCalledWith({ factorId: "f1", code: "123456" });
  });

  it("quem digita no instante em que o campo aparece não perde o que digitou", async () => {
    const observador = new MutationObserver(() => {
      if (!screen.queryByLabelText("Código")) return;
      observador.disconnect();
      digitar("Código", "123456");
    });
    observador.observe(document.body, { childList: true, subtree: true });
    abrir();
    await clicarAceso("Entrar");
    await waitFor(() => expect(pronto).toHaveBeenCalled());
    expect(m.conferir).toHaveBeenCalledWith({ factorId: "f1", code: "123456" });
  });

  it("e-mail: manda sozinho, recusa o errado com a frase no campo e aceita o certo", async () => {
    m.situacao.mockResolvedValue({ falta: true, fator: "email", email: "do***@x.com" });
    m.email.mockResolvedValueOnce({ ok: false, mensagem: "Código errado ou vencido." });
    abrir();
    expect(await screen.findByText(/do\*\*\*@x\.com/)).toBeInTheDocument();
    await waitFor(() => expect(m.pedir).toHaveBeenCalledTimes(1));
    digitar("Código", "000000");
    await clicarAceso("Entrar");
    expect(await screen.findByRole("alert")).toHaveTextContent("Código errado ou vencido.");
    expect(screen.getByLabelText("Código")).toHaveAttribute("aria-invalid", "true");
    expect(pronto).not.toHaveBeenCalled();
    m.email.mockResolvedValue({ ok: true });
    await clicarAceso("Entrar");
    await waitFor(() => expect(pronto).toHaveBeenCalled());
  });

  async function comRecuperacao() {
    m.recuperar.mockResolvedValue({ ok: true, restantes: 1 });
    abrir();
    await screen.findByLabelText("Código");
    clicar("Usar um código de recuperação");
    digitar("Código de recuperação", "k7qf-9m2x-rt4h");
    await clicarAceso("Entrar");
    expect(await screen.findByRole("heading", { name: "Perdeu o aparelho?" })).toBeInTheDocument();
    expect(screen.getByText("Você ainda tem 1 código de recuperação.")).toBeInTheDocument();
  }

  it("recuperação: pergunta antes, e só entrar NÃO desliga o segundo fator", async () => {
    await comRecuperacao();
    expect(pronto).not.toHaveBeenCalled();
    clicar("Não perdi, só entrar");
    expect(pronto).toHaveBeenCalled();
    expect(m.desligar).not.toHaveBeenCalled();
  });

  it("perdeu: desliga e entra; se o prazo passou, diz e fica na tela", async () => {
    await comRecuperacao();
    m.desligar.mockResolvedValueOnce({ ok: false, mensagem: "Passou do prazo." });
    clicar("Perdi, desligar o segundo fator");
    expect(await screen.findByRole("alert")).toHaveTextContent("Passou do prazo.");
    expect(pronto).not.toHaveBeenCalled();
    m.desligar.mockResolvedValue({ ok: true });
    clicar("Perdi, desligar o segundo fator");
    await waitFor(() => expect(pronto).toHaveBeenCalled());
  });

  it("chave de acesso serve; cancelar no aparelho não vira erro", async () => {
    m.signIn.mockRejectedValueOnce(Object.assign(new Error("x"), { name: "NotAllowedError" }));
    abrir();
    await screen.findByLabelText("Código");
    clicar("Entrar com chave de acesso");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Entrar com chave de acesso" })).toBeEnabled(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    m.signIn.mockResolvedValue({ email: "a@b.c" });
    clicar("Entrar com chave de acesso");
    await waitFor(() => expect(pronto).toHaveBeenCalled());
  });

  it("servidor fora: explica e deixa tentar de novo", async () => {
    m.situacao.mockRejectedValueOnce(new Error("fora"));
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByLabelText("Código")).toBeInTheDocument();
  });
});

describe("perdi o aplicativo e os códigos", () => {
  const LIBERA = "2027-01-04T15:00:00Z";
  const chegar = async () => {
    abrir();
    await screen.findByLabelText("Código");
    clicar("Perdi o aplicativo e os códigos");
  };
  beforeEach(() => m.codigoDaSaida.mockResolvedValue({ ok: true }));

  it("primeiro pedido: explica, manda o código, recusa o errado e mostra a data", async () => {
    m.saida
      .mockResolvedValueOnce({ serve: true, pedido: null })
      .mockResolvedValue({ serve: true, pedido: { libera_em: LIBERA, pronta: false } });
    m.sair
      .mockResolvedValueOnce({ ok: false, mensagem: "Código errado ou vencido." })
      .mockResolvedValue({ ok: true, entrou: false, libera_em: LIBERA });
    await chegar();
    expect(await screen.findByText(/a conta espera 7 dias/)).toBeInTheDocument();
    await clicarAceso("Mandar o código ao meu e-mail");
    await screen.findByLabelText("Código do e-mail");
    digitar("Código do e-mail", "482913");
    await clicarAceso("Fazer o pedido");
    expect(await screen.findByRole("alert")).toHaveTextContent("Código errado ou vencido.");
    await clicarAceso("Fazer o pedido");
    expect(await screen.findByText("O pedido está em espera")).toBeInTheDocument();
    expect(screen.getByText(/Volte a partir de/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mandar o código ao meu e-mail" })).toBeNull();
    expect(pronto).not.toHaveBeenCalled();
  });

  it("espera acabou: prova o e-mail de novo e entra", async () => {
    m.saida.mockResolvedValue({ serve: true, pedido: { libera_em: LIBERA, pronta: true } });
    m.sair.mockResolvedValue({ ok: true, entrou: true });
    await chegar();
    await screen.findByText("A espera acabou");
    await clicarAceso("Mandar o código ao meu e-mail");
    await screen.findByLabelText("Código do e-mail");
    digitar("Código do e-mail", "482913");
    await clicarAceso("Entrar");
    await waitFor(() => expect(pronto).toHaveBeenCalledTimes(1));
    expect(m.sair).toHaveBeenCalledWith({ data: { codigo: "482913" } });
  });

  it("conta com papel vai para a recuperação; falha ao consultar tem como tentar de novo", async () => {
    m.saida.mockRejectedValueOnce(new Error("x")).mockResolvedValue({ serve: false, pedido: null });
    await chegar();
    await screen.findByRole("alert");
    clicar("Tentar de novo");
    expect(await screen.findByRole("link", { name: "Recuperar a conta" })).toHaveAttribute(
      "href",
      "/auth/recuperar-conta",
    );
    clicar("Voltar");
    expect(await screen.findByLabelText("Código")).toBeInTheDocument();
  });

  it("quem usa o código por e-mail não vê esta saída", async () => {
    m.situacao.mockResolvedValue({ falta: true, fator: "email", email: "do***@x.com" });
    abrir();
    await screen.findByLabelText("Código");
    expect(screen.queryByRole("button", { name: "Perdi o aplicativo e os códigos" })).toBeNull();
  });
});

describe("confirmar de novo, já dentro da conta", () => {
  const desistir = vi.fn();
  const confirmar = () =>
    render(<ConfirmarSegundoFator aberto onPronto={pronto} onDesistir={desistir} />);
  beforeEach(() => {
    m.situacao.mockResolvedValue({ falta: false });
    m.meu.mockResolvedValue({ fator: "email", codigosRestantes: 3 });
    m.sessao = { access_token: "t", user: { email: "dona@exemplo.com" } };
  });

  it("a sessão completa também digita o código, e o endereço vai mascarado", async () => {
    m.email.mockResolvedValue({ ok: true });
    confirmar();
    const dialogo = await screen.findByRole("dialog", { name: "Confirme que é você" });
    await waitFor(() => expect(m.pedir).toHaveBeenCalledTimes(1));
    expect(dialogo).not.toHaveTextContent("dona@exemplo.com");
    expect(pronto).not.toHaveBeenCalled();
    digitar("Código", "123456");
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirmar" })).toBeEnabled());
    clicar("Confirmar");
    await waitFor(() => expect(pronto).toHaveBeenCalledTimes(1));
  });

  it("não oferece chave de acesso (abriria outra sessão), e cancelar não sai da conta", async () => {
    confirmar();
    await screen.findByLabelText("Código");
    expect(screen.queryByRole("button", { name: "Entrar com chave de acesso" })).toBeNull();
    clicar("Cancelar");
    expect(desistir).toHaveBeenCalledTimes(1);
  });

  it("código de recuperação confirma direto, sem perguntar se perdeu o aparelho", async () => {
    m.recuperar.mockResolvedValue({ ok: true, restantes: 2 });
    confirmar();
    await screen.findByLabelText("Código");
    clicar("Usar um código de recuperação");
    digitar("Código de recuperação", "k7qf-9m2x-rt4h");
    clicar("Confirmar");
    await waitFor(() => expect(pronto).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Perdeu o aparelho?")).toBeNull();
  });
});
