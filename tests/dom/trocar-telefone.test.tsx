import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * F23 passo 2, fatia 3 (R101, R102, R109, R111): "Trocar telefone" em
 * /app/perfil. O Auth é simulado; nenhum SMS sai. Nada muda antes do código
 * certo: onTrocado só é chamado depois do verifyOtp sem erro.
 */
type Resposta = {
  data: { user: Record<string, unknown> | null; session?: { access_token: string } };
  error: unknown;
};

const auth = vi.hoisted(() => ({
  updateUser: vi.fn<(attrs: { phone: string }) => Promise<Resposta>>(),
  verifyOtp: vi.fn<(params: { phone: string; token: string; type: string }) => Promise<Resposta>>(),
  getUser: vi.fn<() => Promise<Resposta>>(),
  signOut: vi.fn<(o: { scope: string }) => Promise<{ error: unknown }>>(),
}));

const apresentar = vi.hoisted(() =>
  vi.fn<(nome: string, args: { _segredo: string }) => Promise<{ error: unknown }>>(),
);
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth, rpc: apresentar } }));
const liberar = vi.hoisted(() =>
  vi.fn<(tipo: string, valor?: string) => Promise<{ situacao: string; segredo?: string }>>(
    async () => ({ situacao: "pode" }),
  ),
);
vi.mock("@/lib/conta/liberar-credencial", () => ({
  avisoDaLiberacao: (s: string) => (s === "aguarde" ? "aguarde" : "não conferiu"),
  liberarCredencial: liberar,
}));
const numeroServe = vi.hoisted(() =>
  vi.fn<(d: { data: { fone: string } }) => Promise<string>>(async () => "serve"),
);
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/conta/trocar-telefone.functions", () => ({ numeroServeParaTroca: numeroServe }));
vi.mock("@/components/auth/confirmar-segundo-fator", () => ({
  ConfirmarSegundoFator: ({ aberto, onPronto }: { aberto: boolean; onPronto: () => void }) =>
    aberto ? (
      <button type="button" onClick={onPronto}>
        Verificar código
      </button>
    ) : null,
}));
const aviso = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { warning: aviso } }));
vi.mock("@/components/conta/acessos-do-suporte", () => ({
  AcessosDoSuporte: () => <section aria-label="Suporte na conta agora" />,
}));

import { TrocarTelefone } from "@/components/conta/trocar-telefone";
import {
  MENSAGEM_SMS_FORA_DO_BRASIL,
  MENSAGEM_SMS_INDISPONIVEL,
  MENSAGEM_SMS_JA_PEDIDO,
  MENSAGEM_SMS_MUITAS_TENTATIVAS,
} from "@/lib/sms/mensagens";
import {
  MENSAGEM_CODIGO_INVALIDO,
  MENSAGEM_CODIGO_VAZIO,
  MENSAGEM_MESMO_TELEFONE,
  MENSAGEM_NAO_CONFIRMOU,
  MENSAGEM_NUMERO_JA_NA_CONTA,
  MENSAGEM_NUMERO_NAO_PODE,
} from "@/lib/conta/trocar-telefone";

const pendente = (novo: string): Resposta => ({
  data: { user: { id: "u1", phone: "5561999990000", new_phone: novo } },
  error: null,
});

let onTrocado: ReturnType<typeof vi.fn<(nacional: string) => void>>;
let onAbrir: ReturnType<typeof vi.fn<() => void>>;

function renderizar() {
  onTrocado = vi.fn<(nacional: string) => void>();
  onAbrir = vi.fn<() => void>();
  render(
    <TrocarTelefone
      atuais={["61999990000", "5561999990000"]}
      onTrocado={onTrocado}
      onAbrir={onAbrir}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Trocar telefone" }));
}

function digitarNumero(valor: string) {
  fireEvent.change(screen.getByLabelText("Número novo"), { target: { value: valor } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar código" }));
}

beforeEach(() => {
  auth.updateUser.mockReset();
  liberar.mockReset().mockResolvedValue({ situacao: "pode" });
  numeroServe.mockReset().mockResolvedValue("serve");
  auth.verifyOtp.mockReset();
  apresentar.mockReset().mockResolvedValue({ error: null });
  auth.getUser.mockReset().mockResolvedValue({ data: { user: null }, error: null });
  auth.signOut.mockReset().mockResolvedValue({ error: null });
  aviso.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Trocar telefone: número novo", () => {
  it("aparelho a confirmar: não pede o código, e diz como confirmar (3497)", async () => {
    liberar.mockResolvedValue({ situacao: "aparelho" });
    renderizar();
    digitarNumero("(61) 98888-0000");
    expect(await screen.findByText(/ainda não foi confirmado/)).toBeTruthy();
    expect(liberar).toHaveBeenCalledWith("telefone", "5561988880000");
    expect(auth.updateUser).not.toHaveBeenCalled();
    // o banco não respondeu: também não pede
    liberar.mockResolvedValue({ situacao: "sem-resposta" });
    fireEvent.click(screen.getByRole("button", { name: "Enviar código" }));
    await waitFor(() => expect(liberar).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/ainda não foi confirmado/)).toBeNull());
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("número que não serve: a mesma frase de sempre, sem gastar SMS nem dizer por quê (3513)", async () => {
    numeroServe.mockResolvedValue("nao_serve");
    renderizar();
    digitarNumero("(61) 98888-0000");
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_NUMERO_NAO_PODE);
    expect(numeroServe).toHaveBeenCalledWith({ data: { fone: "5561988880000" } });
    expect(auth.updateUser).not.toHaveBeenCalled();
    // muitas perguntas: a frase diz isso, sem falar do número
    numeroServe.mockResolvedValue("muitas_tentativas");
    fireEvent.click(screen.getByRole("button", { name: "Enviar código" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(MENSAGEM_SMS_MUITAS_TENTATIVAS),
    );
    expect(auth.updateUser).not.toHaveBeenCalled();
    // sem resposta do servidor: também não pede, e a frase é a de falha
    numeroServe.mockRejectedValue(new Error("x"));
    fireEvent.click(screen.getByRole("button", { name: "Enviar código" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(MENSAGEM_SMS_INDISPONIVEL),
    );
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("abrir o diálogo avisa a página (que tira o aviso da troca anterior)", () => {
    renderizar();
    expect(onAbrir).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("número fora do padrão: mensagem e nenhum SMS pedido", async () => {
    renderizar();
    digitarNumero("98765-4321");
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_SMS_FORA_DO_BRASIL);
    expect(screen.getByLabelText("Número novo").getAttribute("aria-invalid")).toBe("true");
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("conta com segundo fator: confirma antes, e o SMS sai para o número já digitado", async () => {
    liberar.mockResolvedValueOnce({ situacao: "confirmar" });
    auth.updateUser.mockResolvedValue(pendente("5561988887777"));
    renderizar();
    digitarNumero("(61) 98888-7777");
    const verificar = await screen.findByText("Verificar código");
    expect(auth.updateUser).not.toHaveBeenCalled();
    fireEvent.click(verificar);
    await waitFor(() => expect(auth.updateUser).toHaveBeenCalledWith({ phone: "5561988887777" }));
    expect(await screen.findByLabelText("Código do SMS")).toBeTruthy();
  });

  it.each([
    ["sem resposta do banco", "sem-resposta", "não conferiu"],
    ["o e-mail acabou de ser concluído", "aguarde", "aguarde"],
  ])("%s: nenhum SMS pedido, e o número fica", async (_n, situacao, aviso) => {
    liberar.mockResolvedValueOnce({ situacao });
    renderizar();
    digitarNumero("(61) 98888-7777");
    expect((await screen.findByRole("alert")).textContent).toBe(aviso);
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(screen.getByLabelText<HTMLInputElement>("Número novo").value).toBe("(61) 98888-7777");
  });

  it("o mesmo número de hoje: mensagem e nenhum SMS pedido", async () => {
    renderizar();
    digitarNumero("(61) 99999-0000");
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_MESMO_TELEFONE);
    expect(auth.updateUser).not.toHaveBeenCalled();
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
    expect(alerta).toContain("fale com o estabelecimento");
    expect(screen.getByLabelText("Número novo")).toBeTruthy();
  });

  it("hook sem chave da SMS Dev: a frase do hook, nunca o texto cru", async () => {
    auth.updateUser.mockResolvedValue({
      data: { user: null },
      error: { status: 503, message: MENSAGEM_SMS_INDISPONIVEL },
    });
    renderizar();
    digitarNumero("61987654321");
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_SMS_INDISPONIVEL);
  });

  it.each([
    [
      "o Auth manda esperar",
      {
        code: "over_sms_send_rate_limit",
        status: 429,
        message: "For security purposes, you can only request this after 42 seconds.",
      },
    ],
    ["o hook diz que já mandou", { status: 409, message: MENSAGEM_SMS_JA_PEDIDO }],
  ])("outro pedido gastou a vez deste número (%s): segue para o código", async (_n, error) => {
    auth.updateUser.mockResolvedValue({ data: { user: null }, error });
    auth.getUser.mockResolvedValue(pendente("5561987654321"));
    renderizar();
    digitarNumero("61987654321");
    expect(await screen.findByLabelText("Código do SMS")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: /^Reenviar código em/ })).toBeTruthy();
  });

  it("o número pendente é outro: fica na mesma etapa e mostra a frase", async () => {
    auth.updateUser.mockResolvedValue({
      data: { user: null },
      error: { status: 409, message: MENSAGEM_SMS_JA_PEDIDO },
    });
    auth.getUser.mockResolvedValue(pendente("5561911112222"));
    renderizar();
    digitarNumero("61987654321");
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_SMS_JA_PEDIDO);
    expect(screen.queryByLabelText("Código do SMS")).toBeNull();
  });

  it("limite do Auth: muitas tentativas e espera visível antes de pedir de novo", async () => {
    auth.updateUser.mockResolvedValue({
      data: { user: null },
      error: {
        code: "over_sms_send_rate_limit",
        status: 429,
        message: "For security purposes, you can only request this after 42 seconds.",
      },
    });
    renderizar();
    digitarNumero("61987654321");
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_SMS_MUITAS_TENTATIVAS);
    const botao = screen.getByRole("button", { name: "Enviar código em 42 s" });
    expect((botao as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Trocar telefone: código", () => {
  async function chegarAoCodigo() {
    auth.updateUser.mockResolvedValue(pendente("5561987654321"));
    renderizar();
    digitarNumero("(61) 98765-4321");
    return (await screen.findByLabelText("Código do SMS")) as HTMLInputElement;
  }

  it("pede o SMS para 55 + número e mostra para onde foi", async () => {
    await chegarAoCodigo();
    expect(auth.updateUser).toHaveBeenCalledWith({ phone: "5561987654321" });
    expect(screen.getByText(/Enviamos um código por SMS para \(61\) 98765-4321/)).toBeTruthy();
    expect(onTrocado).not.toHaveBeenCalled();
  });

  it("código certo: confirma como phone_change e só então avisa a tela", async () => {
    const campo = await chegarAoCodigo();
    auth.verifyOtp.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    fireEvent.change(campo, { target: { value: "123 456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(onTrocado).toHaveBeenCalledWith("61987654321"));
    expect(auth.verifyOtp).toHaveBeenCalledWith({
      phone: "5561987654321",
      token: "123456",
      type: "phone_change",
    });
    // quem estava dentro em outro aparelho sai (R64-A)
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "others" });
    expect(aviso).not.toHaveBeenCalled();
    // o diálogo fecha
    await waitFor(() => expect(screen.queryByLabelText("Código do SMS")).toBeNull());
  });

  it("sessão nova: a tela só relê o cadastro depois de o aparelho se apresentar nela (3479)", async () => {
    const campo = await chegarAoCodigo();
    const token = `x.${btoa(JSON.stringify({ session_id: "sessao-nova" }))}.x`;
    auth.verifyOtp.mockResolvedValue({
      data: { user: { id: "u1" }, session: { access_token: token } },
      error: null,
    });
    let apresentou = (_: { error: null }) => {};
    apresentar.mockReturnValue(new Promise((ok) => (apresentou = ok)));
    fireEvent.change(campo, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() =>
      expect(apresentar).toHaveBeenCalledWith("brizu_reconhecer_aparelho", {
        _segredo: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    );
    expect(onTrocado).not.toHaveBeenCalled();
    apresentou({ error: null });
    await waitFor(() => expect(onTrocado).toHaveBeenCalledWith("61987654321"));
  });

  it("não conseguiu sair dos outros aparelhos: a troca vale, e a pessoa é avisada", async () => {
    const campo = await chegarAoCodigo();
    auth.verifyOtp.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    auth.signOut.mockRejectedValue(new Error("sem rede"));
    fireEvent.change(campo, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(onTrocado).toHaveBeenCalledWith("61987654321"));
    expect(aviso.mock.calls[0]![0]).toMatch(/não conseguimos sair dos outros aparelhos/);
    // o aviso fica na tela e deixa tentar de novo
    auth.signOut.mockResolvedValue({ error: null });
    aviso.mock.calls[0]![1].action.onClick();
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(2));
    expect(aviso).toHaveBeenCalledTimes(1);
  });

  it("o número ganhou dono depois do SMS: a frase de número que não serve, e não um erro sem explicação (3513)", async () => {
    const campo = await chegarAoCodigo();
    auth.verifyOtp.mockResolvedValue({
      data: { user: null },
      error: { code: "unexpected_failure", status: 500, message: "Error updating user" },
    });
    const confirmarCom = async (serve: string, frase: string) => {
      numeroServe.mockResolvedValue(serve);
      fireEvent.change(campo, { target: { value: "123456" } });
      fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
      await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(frase));
    };
    await confirmarCom("nao_serve", MENSAGEM_NUMERO_NAO_PODE);
    await confirmarCom("serve", MENSAGEM_NAO_CONFIRMOU);
    expect(onTrocado).not.toHaveBeenCalled();
  });

  it("código errado: mensagem, campo limpo e nada muda", async () => {
    const campo = await chegarAoCodigo();
    auth.verifyOtp.mockResolvedValue({
      data: { user: null },
      error: { code: "otp_expired", status: 403, message: "Token has expired or is invalid" },
    });
    fireEvent.change(campo, { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_CODIGO_INVALIDO);
    expect(campo.value).toBe("");
    expect(onTrocado).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("código com menos ou mais de 6 números: pede os 6 sem chamar o Auth", async () => {
    const campo = await chegarAoCodigo();
    for (const errado of ["123", "1234567"]) {
      fireEvent.change(campo, { target: { value: errado } });
      fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toBe(MENSAGEM_CODIGO_VAZIO),
      );
    }
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("reenviar só depois da espera, e reenvia para o mesmo número", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await chegarAoCodigo();
    const reenviar = () =>
      screen.getByRole("button", { name: /^Reenviar código/ }) as HTMLButtonElement;
    expect(reenviar().disabled).toBe(true);
    expect(reenviar().textContent).toBe("Reenviar código em 60 s");
    for (let i = 0; i < 60; i++) {
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
    }
    expect(reenviar().disabled).toBe(false);
    fireEvent.click(reenviar());
    await waitFor(() => expect(auth.updateUser).toHaveBeenCalledTimes(2));
    expect(auth.updateUser).toHaveBeenLastCalledWith({ phone: "5561987654321" });
  });

  it("usar outro número volta ao primeiro passo", async () => {
    await chegarAoCodigo();
    fireEvent.click(screen.getByRole("button", { name: "Usar outro número" }));
    expect(await screen.findByLabelText("Número novo")).toBeTruthy();
  });
});

describe("Trocar telefone: respostas inesperadas do Auth", () => {
  it("clique duplo no envio: um pedido só ao Auth", async () => {
    let soltar: (r: Resposta) => void = () => {};
    auth.updateUser.mockReturnValue(new Promise<Resposta>((r) => (soltar = r)));
    renderizar();
    fireEvent.change(screen.getByLabelText("Número novo"), { target: { value: "61987654321" } });
    const enviar = screen.getByRole("button", { name: "Enviar código" });
    fireEvent.click(enviar);
    fireEvent.click(enviar);
    fireEvent.submit(enviar.closest("form") as HTMLFormElement);
    soltar(pendente("5561987654321"));
    expect(await screen.findByLabelText("Código do SMS")).toBeTruthy();
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
  });

  it("o Auth recusou sem dizer por quê: a tela confere se é o suporte que está na conta", async () => {
    auth.updateUser.mockResolvedValue({
      data: { user: null },
      error: { status: 500, code: "unexpected_failure" },
    });
    renderizar();
    expect(screen.queryByLabelText("Suporte na conta agora")).toBeNull();
    digitarNumero("61987654321");
    expect(await screen.findByLabelText("Suporte na conta agora")).toBeTruthy();
  });

  it("rede caiu ao pedir o SMS: frase de indisponível e o botão volta", async () => {
    auth.updateUser.mockRejectedValue(new TypeError("Failed to fetch"));
    renderizar();
    digitarNumero("61987654321");
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_SMS_INDISPONIVEL);
    expect(
      (screen.getByRole("button", { name: "Enviar código" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("rede caiu ao confirmar: nada muda e a pessoa pode tentar de novo", async () => {
    auth.updateUser.mockResolvedValue(pendente("5561987654321"));
    auth.verifyOtp.mockRejectedValue(new TypeError("Failed to fetch"));
    renderizar();
    digitarNumero("61987654321");
    fireEvent.change(await screen.findByLabelText("Código do SMS"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_NAO_CONFIRMOU);
    expect(onTrocado).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Confirmar" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("Auth local sem confirmação por SMS: já trocou, avisa a tela sem pedir código", async () => {
    auth.updateUser.mockResolvedValue({
      data: { user: { id: "u1", phone: "5561987654321" } },
      error: null,
    });
    renderizar();
    digitarNumero("61987654321");
    await waitFor(() => expect(onTrocado).toHaveBeenCalledWith("61987654321"));
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("aviso de vaga com o número que já é o da conta: diz o que fazer, e outro número segue", async () => {
    auth.updateUser.mockResolvedValueOnce({
      data: { user: { id: "u1", phone: "5561999990000" } },
      error: null,
    });
    auth.updateUser.mockResolvedValueOnce(pendente("5561987654321"));
    const confirmado = vi.fn();
    render(<TrocarTelefone modo="confirmar" atuais={[]} onTrocado={confirmado} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar meu telefone" }));
    const enviar = (numero: string) => {
      fireEvent.change(screen.getByLabelText("Seu telefone"), { target: { value: numero } });
      fireEvent.click(screen.getByRole("button", { name: "Enviar código" }));
    };
    enviar("61999990000");
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_NUMERO_JA_NA_CONTA);
    enviar("61987654321");
    expect(await screen.findByLabelText("Código do SMS")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(confirmado).not.toHaveBeenCalled();
  });

  it("sem número pendente nem trocado: indisponível, sem passo de código", async () => {
    auth.updateUser.mockResolvedValue({
      data: { user: { id: "u1", phone: "5561999990000" } },
      error: null,
    });
    renderizar();
    digitarNumero("61987654321");
    expect((await screen.findByRole("alert")).textContent).toBe(MENSAGEM_SMS_INDISPONIVEL);
    expect(screen.queryByLabelText("Código do SMS")).toBeNull();
    expect(onTrocado).not.toHaveBeenCalled();
  });
});
