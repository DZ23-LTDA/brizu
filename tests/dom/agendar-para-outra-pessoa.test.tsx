import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * R61, fatia 2: no passo dos dados, "Para mim" ou "Para outra pessoa".
 * - para mim (o padrão): nada muda no pedido;
 * - para outra pessoa: o nome de quem será atendido é obrigatório, na regra do
 *   banco, vai normalizado ao servidor e aparece na confirmação; com o nome
 *   preenchido, a confirmação do responsável é obrigatória e a versão do texto
 *   vai junto;
 * - horário ocupado: a escolha e o nome voltam com a pessoa à etapa do horário.
 */
const toast = { error: vi.fn(), success: vi.fn(), message: vi.fn() };
vi.mock("@/lib/aviso", () => ({ toast }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: () => Promise.resolve({ data: { session: null } }),
      signOut: () => Promise.resolve({ error: null }),
    },
  },
}));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (original) => ({
  ...(await original<typeof import("@/lib/financeiro/pagamento-agendamento")>()),
  previsaoDaCobranca: () => Promise.resolve({ cobraOnline: false }),
}));

const { StepClientInfo } = await import("@/components/booking-wizard/StepClientInfo");
const { ORIENTACAO_DO_ATENDIDO, DECLARACAO_DO_RESPONSAVEL } =
  await import("@/lib/atendimento/declaracao-do-responsavel");
const {
  MENSAGEM_ATENDIDO_VAZIO,
  MENSAGEM_ATENDIDO_INVALIDO,
  MENSAGEM_DECLARACAO,
  MENSAGEM_DECLARACAO_MUDOU,
} = await import("@/lib/comum/validation");

function caixa() {
  return screen.getByRole("checkbox", {
    name: DECLARACAO_DO_RESPONSAVEL.texto,
  }) as HTMLInputElement;
}

const retornos = {
  onBooked: vi.fn(),
  onHorarioOcupado: vi.fn(),
  onEnvio: vi.fn(() => ({ terminar: vi.fn(), confirmadoForaDaTela: vi.fn() })),
};
const inicio = new Date("2026-12-20T13:00:00Z");

function tela(dadosIniciais?: Parameters<typeof StepClientInfo>[0]["dadosIniciais"]) {
  return render(
    <StepClientInfo
      shop={{ id: "loja-1", slug: "loja", name: "Loja", timezone: "America/Sao_Paulo" } as never}
      service={{ id: "s1", name: "Corte", price: 40 } as never}
      professional={{ id: "p1", name: "Ana" } as never}
      slot={{
        start: inicio,
        end: new Date(inicio.getTime() + 1.8e6),
        iso: inicio.toISOString(),
        label: "10:00",
      }}
      authedUser={null}
      dadosIniciais={dadosIniciais}
      {...retornos}
    />,
  );
}

const resposta = (status: number, corpo: unknown) =>
  Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(corpo) });

function corpoEnviado(): Record<string, unknown> {
  const init = vi.mocked(globalThis.fetch).mock.calls[0]![1] as { body: string };
  return JSON.parse(init.body) as Record<string, unknown>;
}

async function enviar(nomeDoCampo: "Nome" | "Seu nome") {
  fireEvent.change(screen.getByLabelText(nomeDoCampo), { target: { value: "João Silva" } });
  fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "61988887777" } });
  await act(async () => {
    fireEvent.submit(screen.getByLabelText(nomeDoCampo).closest("form")!);
  });
}

describe("agendar para outra pessoa (passo dos dados)", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    for (const f of [retornos, toast].flatMap((o) => Object.values(o))) f.mockClear();
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        resposta(201, {
          ok: true,
          appointment_id: "ag-1",
          token: null,
          pagamento: null,
          link_do_horario: null,
        }),
      ),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("o padrão é para mim: sem campo a mais e o pedido de sempre", async () => {
    tela();
    expect((screen.getByLabelText("Para mim") as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByLabelText("Nome de quem será atendido")).toBeNull();
    await enviar("Nome");
    await vi.waitFor(() => expect(retornos.onBooked).toHaveBeenCalledTimes(1));
    expect(corpoEnviado()).not.toHaveProperty("atendido_nome");
    expect(retornos.onBooked.mock.calls[0]![0]).toMatchObject({ atendidoNome: null });
  });

  it("para outra pessoa: o campo aparece com a orientação, e o nome de quem agenda vira 'Seu nome'", () => {
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    const campo = screen.getByLabelText("Nome de quem será atendido");
    const orientacao = screen.getByText(ORIENTACAO_DO_ATENDIDO);
    expect(campo.getAttribute("aria-describedby")?.split(" ")).toContain(orientacao.id);
    expect(screen.getByLabelText("Seu nome")).toBeTruthy();
  });

  it("sem o nome de quem será atendido, não envia e diz o que falta", async () => {
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    await enviar("Seu nome");
    expect(await screen.findByText(MENSAGEM_ATENDIDO_VAZIO)).toBeTruthy();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    const campo = screen.getByLabelText("Nome de quem será atendido");
    expect(campo.getAttribute("aria-invalid")).toBe("true");
  });

  it("nome fora da regra do banco (com número) não envia", async () => {
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "Pedro 2" },
    });
    await enviar("Seu nome");
    expect(await screen.findByText(MENSAGEM_ATENDIDO_INVALIDO)).toBeTruthy();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("com o nome: vai normalizado ao servidor e aparece na confirmação", async () => {
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "  Pedro   Henrique " },
    });
    fireEvent.click(caixa());
    await enviar("Seu nome");
    await vi.waitFor(() => expect(retornos.onBooked).toHaveBeenCalledTimes(1));
    const corpo = corpoEnviado();
    expect(corpo.atendido_nome).toBe("Pedro Henrique");
    expect(corpo.declaracao_versao).toBe(DECLARACAO_DO_RESPONSAVEL.versao);
    // quem agenda segue sendo o responsável: nome e telefone dele
    expect(corpo.guest).toMatchObject({ name: "João Silva", phone: "61988887777" });
    expect(retornos.onBooked.mock.calls[0]![0]).toMatchObject({ atendidoNome: "Pedro Henrique" });
  });

  it("voltou para 'Para mim': o nome digitado não vai e o erro some", async () => {
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    await enviar("Seu nome");
    expect(await screen.findByText(MENSAGEM_ATENDIDO_VAZIO)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "Pedro" },
    });
    fireEvent.click(screen.getByLabelText("Para mim"));
    expect(screen.queryByText(MENSAGEM_ATENDIDO_VAZIO)).toBeNull();
    expect(screen.queryByLabelText("Nome de quem será atendido")).toBeNull();
    await enviar("Nome");
    await vi.waitFor(() => expect(retornos.onBooked).toHaveBeenCalledTimes(1));
    expect(corpoEnviado()).not.toHaveProperty("atendido_nome");
  });

  it("horário ocupado: a escolha e o nome voltam com a pessoa", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(409, { ok: false, code: "BOOKING_CONFLICT" })),
    );
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "Pedro" },
    });
    fireEvent.click(caixa());
    await enviar("Seu nome");
    await vi.waitFor(() => expect(retornos.onHorarioOcupado).toHaveBeenCalledTimes(1));
    expect(retornos.onHorarioOcupado.mock.calls[0]![0]).toMatchObject({
      name: "João Silva",
      paraOutraPessoa: true,
      atendidoNome: "Pedro",
    });
  });

  it("de volta ao passo, o que foi digitado reaparece", () => {
    tela({
      name: "João Silva",
      phone: "61988887777",
      paraOutraPessoa: true,
      atendidoNome: "Pedro",
    });
    expect((screen.getByLabelText("Para outra pessoa") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Nome de quem será atendido") as HTMLInputElement).value).toBe(
      "Pedro",
    );
  });

  it("Tentar de novo reenvia o mesmo 'para quem' e o mesmo nome, mesmo se a pessoa mexeu", async () => {
    const f = vi
      .fn()
      .mockImplementationOnce(() => Promise.reject(new TypeError("Failed to fetch")))
      .mockImplementation(() =>
        resposta(201, { ok: true, appointment_id: "ag-1", token: null, pagamento: null }),
      );
    vi.stubGlobal("fetch", f);
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "Pedro" },
    });
    fireEvent.click(caixa());
    await enviar("Seu nome");
    await screen.findByTestId("aviso-sem-resposta", {}, { timeout: 5000 });
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "Lia" },
    });
    fireEvent.click(screen.getByLabelText("Para mim"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    const chave = (n: number) =>
      (f.mock.calls[n]![1] as { headers: Record<string, string> }).headers["Idempotency-Key"];
    expect(chave(1)).toBe(chave(0));
    const corpo = JSON.parse((f.mock.calls[1]![1] as { body: string }).body) as Record<
      string,
      unknown
    >;
    expect(corpo.atendido_nome).toBe("Pedro");
    expect(corpo.declaracao_versao).toBe(DECLARACAO_DO_RESPONSAVEL.versao);
  });

  it("com o nome e sem marcar a confirmação, não envia; o foco vai para a caixa", async () => {
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "Pedro" },
    });
    expect(caixa().checked).toBe(false);
    await enviar("Seu nome");
    expect(await screen.findByText(MENSAGEM_DECLARACAO)).toBeTruthy();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(caixa()));
  });

  it("trocou o nome depois de marcar: a caixa volta desmarcada (espaços a mais não contam)", () => {
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    const campo = screen.getByLabelText("Nome de quem será atendido");
    fireEvent.change(campo, { target: { value: "Pedro" } });
    fireEvent.click(caixa());
    fireEvent.change(campo, { target: { value: " Pedro  " } });
    expect(caixa().checked).toBe(true);
    fireEvent.change(campo, { target: { value: "Lucas" } });
    expect(caixa().checked).toBe(false);
  });

  it("o servidor devolve a mesma versão como desatualizada: erro geral, sem rodar em círculo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        resposta(409, {
          ok: false,
          code: "DECLARACAO_DESATUALIZADA",
          declaracao: DECLARACAO_DO_RESPONSAVEL,
        }),
      ),
    );
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "Pedro" },
    });
    fireEvent.click(caixa());
    await enviar("Seu nome");
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.queryByText(MENSAGEM_DECLARACAO_MUDOU)).toBeNull();
    expect(retornos.onHorarioOcupado).not.toHaveBeenCalled();
  });

  it("apagou o nome: a caixa some e, com outro nome, volta desmarcada", () => {
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    const campo = screen.getByLabelText("Nome de quem será atendido");
    expect(screen.queryByRole("checkbox", { name: DECLARACAO_DO_RESPONSAVEL.texto })).toBeNull();
    fireEvent.change(campo, { target: { value: "Pedro" } });
    fireEvent.click(caixa());
    expect(caixa().checked).toBe(true);
    fireEvent.change(campo, { target: { value: "" } });
    expect(screen.queryByRole("checkbox", { name: DECLARACAO_DO_RESPONSAVEL.texto })).toBeNull();
    fireEvent.change(campo, { target: { value: "Lia" } });
    expect(caixa().checked).toBe(false);
  });

  it("o texto mudou no servidor: a página mostra o novo, desmarcado, e reenvia com a versão nova", async () => {
    const NOVO = {
      texto: "Texto novo da confirmação, versão dois.",
      versao: "r61-v2",
      exigeConfirmacao: true,
    };
    const f = vi
      .fn()
      .mockImplementationOnce(() =>
        resposta(409, { ok: false, code: "DECLARACAO_DESATUALIZADA", declaracao: NOVO }),
      )
      .mockImplementation(() =>
        resposta(201, { ok: true, appointment_id: "ag-1", token: null, pagamento: null }),
      );
    vi.stubGlobal("fetch", f);
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "Pedro" },
    });
    fireEvent.click(caixa());
    await enviar("Seu nome");
    const nova = (await screen.findByRole("checkbox", { name: NOVO.texto })) as HTMLInputElement;
    expect(nova.checked).toBe(false);
    expect(screen.getByText(MENSAGEM_DECLARACAO_MUDOU)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(nova));
    expect(retornos.onHorarioOcupado).not.toHaveBeenCalled();
    fireEvent.click(nova);
    await enviar("Seu nome");
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    const corpo = JSON.parse((f.mock.calls[1]![1] as { body: string }).body) as Record<
      string,
      unknown
    >;
    expect(corpo.declaracao_versao).toBe("r61-v2");
  });

  it("versão recusada sem texto novo na resposta: erro geral, sem pedir a caixa de novo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(409, { ok: false, code: "DECLARACAO_DESATUALIZADA" })),
    );
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "Pedro" },
    });
    fireEvent.click(caixa());
    await enviar("Seu nome");
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.queryByText(MENSAGEM_DECLARACAO_MUDOU)).toBeNull();
  });

  it("o servidor recusou por falta da confirmação: a caixa volta desmarcada com o aviso", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => resposta(400, { ok: false, code: "DECLARACAO_OBRIGATORIA" })),
    );
    tela();
    fireEvent.click(screen.getByLabelText("Para outra pessoa"));
    fireEvent.change(screen.getByLabelText("Nome de quem será atendido"), {
      target: { value: "Pedro" },
    });
    fireEvent.click(caixa());
    await enviar("Seu nome");
    expect(await screen.findByText(MENSAGEM_DECLARACAO)).toBeTruthy();
    expect(caixa().checked).toBe(false);
  });

  it("para mim: a versão da confirmação não vai", async () => {
    tela();
    await enviar("Nome");
    await vi.waitFor(() => expect(retornos.onBooked).toHaveBeenCalledTimes(1));
    expect(corpoEnviado()).not.toHaveProperty("declaracao_versao");
  });
});
