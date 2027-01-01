import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R031: "Vincular meus cadastros" em /app/perfil (conta sem telefone). O
 * diálogo é o da troca no modo "vincular": o mesmo caminho no Auth
 * (updateUser + verifyOtp do tipo phone_change, que faz o banco provar o
 * número e ligar as fichas), com textos próprios. O Auth é simulado; nenhum
 * SMS sai. Nada liga antes do código certo: onTrocado só depois do verifyOtp
 * sem erro.
 */
type Resposta = { data: { user: Record<string, unknown> | null }; error: unknown };

const auth = vi.hoisted(() => ({
  updateUser: vi.fn<(attrs: { phone: string }) => Promise<Resposta>>(),
  verifyOtp: vi.fn<(params: { phone: string; token: string; type: string }) => Promise<Resposta>>(),
}));

vi.mock("@/components/conta/acessos-do-suporte", () => ({ AcessosDoSuporte: () => null }));
vi.mock("@/integrations/supabase/client", () => ({
  // o aparelho é da conta (3497)
  supabase: { auth, rpc: () => Promise.resolve({ data: { situacao: "livre" }, error: null }) },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/conta/trocar-telefone.functions", () => ({
  numeroServeParaTroca: () => Promise.resolve("serve"),
}));
// conta sem segundo fator e sem suporte aberto: nenhum dos dois aparece aqui
vi.mock("@/components/auth/confirmar-segundo-fator", () => ({ ConfirmarSegundoFator: () => null }));
vi.mock("@/components/conta/acessos-do-suporte", () => ({ AcessosDoSuporte: () => null }));

import { TrocarTelefone } from "@/components/conta/trocar-telefone";
import { MENSAGEM_SMS_MUITAS_TENTATIVAS } from "@/lib/sms/mensagens";
import {
  MENSAGEM_CODIGO_INVALIDO,
  MENSAGEM_NUMERO_NAO_PODE,
  MENSAGEM_SEM_REDE,
  MENSAGEM_VINCULO_SEM_CODIGO,
} from "@/lib/conta/trocar-telefone";

let onTrocado: ReturnType<typeof vi.fn<(nacional: string) => void>>;

function renderizar() {
  onTrocado = vi.fn<(nacional: string) => void>();
  // conta sem telefone: nada a recusar como "o mesmo de hoje"
  render(<TrocarTelefone modo="vincular" atuais={[undefined]} onTrocado={onTrocado} />);
  fireEvent.click(screen.getByRole("button", { name: "Vincular meus cadastros" }));
}

function digitarNumero(valor: string) {
  fireEvent.change(screen.getByLabelText("Seu telefone"), { target: { value: valor } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar código" }));
}

async function chegarAoCodigo() {
  auth.updateUser.mockResolvedValue({
    data: { user: { id: "u1", phone: "", new_phone: "5561987654321" } },
    error: null,
  });
  renderizar();
  digitarNumero("(61) 98765-4321");
  return (await screen.findByLabelText("Código do SMS")) as HTMLInputElement;
}

function ficarSemRede(semRede: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => !semRede });
}

beforeEach(() => {
  auth.updateUser.mockReset();
  auth.verifyOtp.mockReset();
  ficarSemRede(false);
});
afterEach(() => {
  cleanup();
  ficarSemRede(false);
});

describe("Vincular meus cadastros: diálogo", () => {
  it("abre com os textos da vinculação, não os da troca", () => {
    renderizar();
    const dialogo = screen.getByRole("dialog");
    expect(
      screen.getByRole("heading", { name: "Vincular cadastros dos estabelecimentos" }),
    ).toBeTruthy();
    expect(dialogo.textContent).toContain("Digite o telefone que você usa nos estabelecimentos");
    expect(dialogo.textContent).toContain("só são ligados à sua conta depois do código");
  });

  it("código certo: pede o SMS para 55 + número, confirma como phone_change e só então avisa a página", async () => {
    const campo = await chegarAoCodigo();
    expect(auth.updateUser).toHaveBeenCalledWith({ phone: "5561987654321" });
    // foco no campo do código, para digitar direto
    await waitFor(() => expect(document.activeElement).toBe(campo));
    expect(onTrocado).not.toHaveBeenCalled();
    auth.verifyOtp.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    fireEvent.change(campo, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(onTrocado).toHaveBeenCalledWith("61987654321"));
    expect(auth.verifyOtp).toHaveBeenCalledWith({
      phone: "5561987654321",
      token: "123456",
      type: "phone_change",
    });
  });

  it("código errado, vencido ou de outro número: diz por quê, volta o foco e não liga nada", async () => {
    const campo = await chegarAoCodigo();
    // o Auth devolve o mesmo erro para os três casos
    auth.verifyOtp.mockResolvedValue({
      data: { user: null },
      error: { code: "otp_expired", status: 403, message: "Token has expired or is invalid" },
    });
    fireEvent.change(campo, { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_CODIGO_INVALIDO);
    expect(campo.getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(campo));
    expect(onTrocado).not.toHaveBeenCalled();
  });

  it("limite de tentativas ao confirmar: a frase do limite e nada liga", async () => {
    const campo = await chegarAoCodigo();
    auth.verifyOtp.mockResolvedValue({
      data: { user: null },
      error: { code: "over_request_rate_limit", status: 429, message: "Too many requests" },
    });
    fireEvent.change(campo, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_SMS_MUITAS_TENTATIVAS);
    expect(onTrocado).not.toHaveBeenCalled();
  });

  it("o número que já está na ficha de uma loja é aceito (só o da conta é recusado)", async () => {
    auth.updateUser.mockResolvedValue({
      data: { user: { id: "u1", phone: "", new_phone: "5561999990000" } },
      error: null,
    });
    onTrocado = vi.fn<(nacional: string) => void>();
    render(<TrocarTelefone modo="vincular" atuais={[""]} onTrocado={onTrocado} />);
    fireEvent.click(screen.getByRole("button", { name: "Vincular meus cadastros" }));
    digitarNumero("61999990000");
    expect(await screen.findByLabelText("Código do SMS")).toBeTruthy();
    expect(auth.updateUser).toHaveBeenCalledWith({ phone: "5561999990000" });
  });

  it("número de outra conta: frase neutra, que não confirma que o número existe no Brizu", async () => {
    auth.updateUser.mockResolvedValue({
      data: { user: null },
      error: { code: "phone_exists", status: 422, message: "A user with this phone..." },
    });
    renderizar();
    digitarNumero("61987654321");
    const alerta = (await screen.findByRole("alert")).textContent ?? "";
    expect(alerta).toBe(MENSAGEM_NUMERO_NAO_PODE);
    expect(alerta).not.toMatch(/outra conta|já está|cadastrad/i);
    // com caminho de ajuda
    expect(alerta).toContain("fale com o estabelecimento");
    expect(screen.getByLabelText("Seu telefone")).toBeTruthy();
  });

  it("número de outra conta também na confirmação: a mesma frase neutra e nada liga", async () => {
    const campo = await chegarAoCodigo();
    auth.verifyOtp.mockResolvedValue({
      data: { user: null },
      error: { code: "phone_exists", status: 422, message: "A user with this phone..." },
    });
    fireEvent.change(campo, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_NUMERO_NAO_PODE);
    expect(onTrocado).not.toHaveBeenCalled();
  });

  it("Auth que troca o telefone sem mandar código: não diz que ligou e não avisa a página", async () => {
    // confirmação automática (só no ambiente local): o banco não prova nem liga
    auth.updateUser.mockResolvedValue({
      data: { user: { id: "u1", phone: "5561987654321", new_phone: "" } },
      error: null,
    });
    renderizar();
    digitarNumero("61987654321");
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_VINCULO_SEM_CODIGO);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(onTrocado).not.toHaveBeenCalled();
  });

  it("sem rede ao pedir o código: diz isso e não gasta um SMS", async () => {
    renderizar();
    ficarSemRede(true);
    digitarNumero("61987654321");
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_SEM_REDE);
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("sem rede ao confirmar: diz isso, o foco fica no código e o Auth não é chamado", async () => {
    const campo = await chegarAoCodigo();
    ficarSemRede(true);
    fireEvent.change(campo, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_SEM_REDE);
    await waitFor(() => expect(document.activeElement).toBe(campo));
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(onTrocado).not.toHaveBeenCalled();
  });

  it("enquanto confirma, o botão fica ocupado (um pedido por vez)", async () => {
    const campo = await chegarAoCodigo();
    let soltar: (r: Resposta) => void = () => {};
    auth.verifyOtp.mockReturnValue(new Promise<Resposta>((ok) => (soltar = ok)));
    fireEvent.change(campo, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Confirmar" }) as HTMLButtonElement).disabled,
      ).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(auth.verifyOtp).toHaveBeenCalledTimes(1);
    soltar({ data: { user: { id: "u1" } }, error: null });
    await waitFor(() => expect(onTrocado).toHaveBeenCalledTimes(1));
  });
});
