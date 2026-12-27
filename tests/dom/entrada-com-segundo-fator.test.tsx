/** A segunda etapa da entrada: aplicativo, e-mail, recuperação e a pergunta "Perdeu o aparelho?". */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  situacao: vi.fn(),
  pedir: vi.fn(),
  email: vi.fn(),
  recuperar: vi.fn(),
  desligar: vi.fn(),
  signIn: vi.fn(),
  sessao: { access_token: "t" } as object | null,
  conferir: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/conta/segundo-fator.functions", () => ({
  situacaoDaEntrada: m.situacao,
  pedirCodigoDoSegundoFator: m.pedir,
  entrarComCodigoDoEmail: m.email,
  entrarComCodigoDeRecuperacao: m.recuperar,
  desligarFatorPerdido: m.desligar,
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

import { EntradaComSegundoFator } from "@/components/auth/entrada-com-segundo-fator";

const pronto = vi.fn();
const abrir = () => render(<EntradaComSegundoFator onPronto={pronto} />);
const digitar = (rotulo: string, valor: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
const clicar = (nome: string) => fireEvent.click(screen.getByRole("button", { name: nome }));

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
    clicar("Entrar");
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
    await waitFor(() => expect(screen.getByRole("button", { name: "Entrar" })).toBeEnabled());
    clicar("Entrar");
    expect(await screen.findByRole("alert")).toHaveTextContent("Código errado ou vencido.");
    expect(screen.getByLabelText("Código")).toHaveAttribute("aria-invalid", "true");
    expect(pronto).not.toHaveBeenCalled();
    m.email.mockResolvedValue({ ok: true });
    await waitFor(() => expect(screen.getByRole("button", { name: "Entrar" })).toBeEnabled());
    clicar("Entrar");
    await waitFor(() => expect(pronto).toHaveBeenCalled());
  });

  async function comRecuperacao() {
    m.recuperar.mockResolvedValue({ ok: true, restantes: 1 });
    abrir();
    await screen.findByLabelText("Código");
    clicar("Usar um código de recuperação");
    digitar("Código de recuperação", "k7qf-9m2x-rt4h");
    clicar("Entrar");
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
