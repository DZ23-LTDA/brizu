import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Remarcar pelo detalhe do atendimento (A1 da Agenda): dia e horário novos, mesmo
// profissional, pelo MESMO caminho do arraste (brizu_mover_atendimento). Aqui: a lista,
// o envio, as recusas com frase, o impasse do banco, os avisos da equipe e os toques
// repetidos. A concorrência de verdade (duas pessoas, o mesmo horário) é provada no
// banco: tests/sql/agenda-caminhos-concorrencia.sh (corridas mover-mover, mover-criar e criar-mover).

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  lista: vi.fn(),
  toastOk: vi.fn(),
  toastErro: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { success: mocks.toastOk, error: mocks.toastErro } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (nome: string, args: unknown) => mocks.rpc(nome, args) },
}));
vi.mock("@/lib/availability.functions", () => ({
  getRescheduleAvailability: (a: unknown) => mocks.lista(a),
}));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve({}),
}));
// o aviso da equipe tem teste próprio; aqui só o contrato (motivo e os dois botões). O
// dublê fica fora do diálogo, que esconde o resto da página: as buscas usam hidden.
vi.mock("@/components/agenda/confirmar-conflito-google", () => ({
  ConfirmarConflitoGoogle: ({
    aberto,
    motivo,
    onCancelar,
    onConfirmar,
  }: {
    aberto: boolean;
    motivo?: string;
    onCancelar: () => void;
    onConfirmar: () => void;
  }) =>
    aberto ? (
      <div role="alertdialog" aria-label={`aviso ${motivo}`}>
        <button type="button" onClick={onCancelar}>
          Voltar do aviso
        </button>
        <button type="button" onClick={onConfirmar}>
          Marcar mesmo assim
        </button>
      </div>
    ) : null,
}));

const { RemarcarAtendimento } = await import("@/components/agenda/remarcar-atendimento");
const { MENSAGEM_AGENDA_MEXIDA } = await import("@/lib/agenda-acoes");

const SLOTS = [
  {
    starts_at: "2099-01-10T13:00:00.000Z",
    ends_at: "2099-01-10T13:30:00.000Z",
    professional_id: "prof-1",
    professional_name: "Bia",
    label: "10:00",
  },
  {
    starts_at: "2099-01-10T14:00:00.000Z",
    ends_at: "2099-01-10T14:30:00.000Z",
    professional_id: "prof-1",
    professional_name: "Bia",
    label: "11:00",
  },
];

const aoRemarcar = vi.fn();

function montar() {
  return render(
    <RemarcarAtendimento
      appointmentId="ag-1"
      profissionalId="prof-1"
      lojaId="loja-1"
      inicio="2099-01-09T13:00:00.000Z"
      descricao="Ana às 10:00 (Corte)"
      onRemarcado={aoRemarcar}
    />,
  );
}

async function abrir() {
  fireEvent.click(
    screen.getByRole("button", { name: "Remarcar atendimento de Ana às 10:00 (Corte)" }),
  );
  return await screen.findByRole("dialog", { name: "Remarcar atendimento" });
}

async function escolher(rotulo: string) {
  const dialogo = await abrir();
  fireEvent.click(await within(dialogo).findByRole("button", { name: rotulo }));
  return dialogo;
}

const confirmar = (dialogo: HTMLElement, rotulo: string) =>
  fireEvent.click(within(dialogo).getByRole("button", { name: `Remarcar para ${rotulo}` }));

beforeEach(() => {
  mocks.rpc.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
  mocks.lista.mockReset().mockResolvedValue({ slots: SLOTS, notes: [] });
  mocks.toastOk.mockReset();
  mocks.toastErro.mockReset();
  aoRemarcar.mockReset();
});
afterEach(cleanup);

describe("Remarcar no detalhe", () => {
  it("abre no dia do atendimento, lista os horários livres e só confirma depois de escolher", async () => {
    montar();
    const dialogo = await abrir();
    expect(mocks.lista).toHaveBeenCalledWith({
      data: { appointmentId: "ag-1", dateISO: "2099-01-09" },
    });
    expect(await within(dialogo).findByRole("button", { name: "10:00" })).toBeTruthy();
    // sem horário escolhido, o botão de confirmar está desligado
    expect(
      (within(dialogo).getByRole("button", { name: "Remarcar" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("os horários e o botão têm 44 px em tela de toque", async () => {
    montar();
    const dialogo = await abrir();
    const botao = await within(dialogo).findByRole("button", { name: "10:00" });
    expect(botao.className).toContain("h-11");
    expect(botao.className).toContain("min-w-11");
  });

  it("escolher e confirmar manda ao banco o mesmo pedido do arraste, com o profissional do horário", async () => {
    montar();
    const dialogo = await escolher("11:00");
    confirmar(dialogo, "11:00");
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith("brizu_mover_atendimento", {
        _appointment_id: "ag-1",
        _professional_id: "prof-1",
        _starts_at: "2099-01-10T14:00:00.000Z",
        _confirmar_google: false,
        _confirmar_expediente: false,
      }),
    );
    await waitFor(() => expect(aoRemarcar).toHaveBeenCalledTimes(1));
    expect(mocks.toastOk).toHaveBeenCalledWith(expect.stringContaining("11:00"));
    expect(screen.queryByRole("dialog", { name: "Remarcar atendimento" })).toBeNull();
  });

  it("horário tomado por outra pessoa: frase clara, o diálogo fica e a lista é lida de novo", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: false, code: "HORARIO_OCUPADO" }, error: null });
    montar();
    const dialogo = await escolher("10:00");
    confirmar(dialogo, "10:00");
    expect(await within(dialogo).findByRole("alert")).toHaveProperty(
      "textContent",
      "Horário em conflito com outro agendamento.",
    );
    await waitFor(() => expect(mocks.lista).toHaveBeenCalledTimes(2));
    expect(aoRemarcar).not.toHaveBeenCalled();
    // o horário recusado sai da escolha: nada se confirma sem escolher de novo
    expect(
      (within(dialogo).getByRole("button", { name: "Remarcar" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it.each([
    ["BLOQUEADO", "Esse horário está bloqueado na agenda."],
    ["DATA_INVALIDA", "Não dá para mover um agendamento para um horário que já passou."],
    ["ESTADO_INVALIDO", "Este atendimento já foi encerrado e não pode ser movido."],
    ["LOJA_SOMENTE_LEITURA", "Sua conta está em modo de leitura — escolha um plano para alterar"],
  ])("a recusa %s tem frase própria", async (code, frase) => {
    mocks.rpc.mockResolvedValue({ data: { ok: false, code }, error: null });
    montar();
    const dialogo = await escolher("10:00");
    confirmar(dialogo, "10:00");
    const alerta = await within(dialogo).findByRole("alert");
    expect(alerta.textContent).toContain(frase);
    expect(aoRemarcar).not.toHaveBeenCalled();
  });

  it.each([
    ["impasse (40P01)", { code: "40P01", message: "deadlock detected" }],
    ["falha de serialização (40001)", { code: "40001", message: "could not serialize access" }],
  ])("%s: frase própria, nunca a mensagem crua, e a lista é lida de novo", async (_nome, erro) => {
    mocks.rpc.mockResolvedValue({ data: null, error: erro });
    montar();
    const dialogo = await escolher("10:00");
    confirmar(dialogo, "10:00");
    expect((await within(dialogo).findByRole("alert")).textContent).toBe(MENSAGEM_AGENDA_MEXIDA);
    expect(document.body.textContent).not.toMatch(/deadlock|serialize/i);
    await waitFor(() => expect(mocks.lista).toHaveBeenCalledTimes(2));
    expect(aoRemarcar).not.toHaveBeenCalled();
  });

  it("trocar o dia limpa a escolha: o botão de confirmar volta a ficar desligado", async () => {
    montar();
    const dialogo = await escolher("10:00");
    expect(
      (within(dialogo).getByRole("button", { name: "Remarcar para 10:00" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    fireEvent.change(within(dialogo).getByLabelText("Novo dia"), {
      target: { value: "2099-01-11" },
    });
    await within(dialogo).findByRole("button", { name: "11:00" });
    expect(
      (within(dialogo).getByRole("button", { name: "Remarcar" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("resposta perdida (erro desconhecido): a grade é relida sem fechar o detalhe; conflito do banco não", async () => {
    const aoIncerto = vi.fn();
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });
    render(
      <RemarcarAtendimento
        appointmentId="ag-1"
        profissionalId="prof-1"
        lojaId="loja-1"
        inicio="2099-01-09T13:00:00.000Z"
        descricao="Ana às 10:00 (Corte)"
        onRemarcado={aoRemarcar}
        onIncerto={aoIncerto}
      />,
    );
    let dialogo = await escolher("10:00");
    confirmar(dialogo, "10:00");
    await within(dialogo).findByRole("alert");
    expect(aoIncerto).toHaveBeenCalledTimes(1);
    expect(aoRemarcar).not.toHaveBeenCalled();
    // o impasse (40P01) garante que nada foi gravado: não precisa reler a grade
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "40P01", message: "deadlock detected" },
    });
    dialogo = await screen.findByRole("dialog", { name: "Remarcar atendimento" });
    fireEvent.click(await within(dialogo).findByRole("button", { name: "10:00" }));
    confirmar(dialogo, "10:00");
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(aoIncerto).toHaveBeenCalledTimes(1);
  });

  it("falha de rede ou erro desconhecido: frase própria, sem texto técnico", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom interno" } });
    montar();
    const dialogo = await escolher("10:00");
    confirmar(dialogo, "10:00");
    const alerta = await within(dialogo).findByRole("alert");
    expect(alerta.textContent).toContain("Não foi possível remarcar");
    expect(document.body.textContent).not.toContain("boom interno");
  });

  it("fora do expediente: pergunta à equipe e só então repete o pedido com a confirmação", async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: { ok: false, code: "FORA_DO_EXPEDIENTE" }, error: null })
      .mockResolvedValueOnce({ data: { ok: true }, error: null });
    montar();
    const dialogo = await escolher("10:00");
    confirmar(dialogo, "10:00");
    fireEvent.click(
      await screen.findByRole("button", { name: "Marcar mesmo assim", hidden: true }),
    );
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(mocks.rpc.mock.calls[1]![1]).toMatchObject({
      _confirmar_expediente: true,
      _confirmar_google: false,
    });
    await waitFor(() => expect(aoRemarcar).toHaveBeenCalledTimes(1));
    void dialogo;
  });

  it("expediente e depois Google: a segunda confirmação carrega a primeira", async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: { ok: false, code: "FORA_DO_EXPEDIENTE" }, error: null })
      .mockResolvedValueOnce({ data: { ok: false, code: "CONFLITO_GOOGLE" }, error: null })
      .mockResolvedValueOnce({ data: { ok: true }, error: null });
    montar();
    const dialogo = await escolher("10:00");
    confirmar(dialogo, "10:00");
    fireEvent.click(
      await screen.findByRole("button", { name: "Marcar mesmo assim", hidden: true }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Marcar mesmo assim", hidden: true }),
    );
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(3));
    expect(mocks.rpc.mock.calls[2]![1]).toMatchObject({
      _confirmar_expediente: true,
      _confirmar_google: true,
    });
    await waitFor(() => expect(aoRemarcar).toHaveBeenCalledTimes(1));
  });

  it("voltar do aviso não move nada", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: false, code: "CONFLITO_GOOGLE" }, error: null });
    montar();
    const dialogo = await escolher("10:00");
    confirmar(dialogo, "10:00");
    fireEvent.click(await screen.findByRole("button", { name: "Voltar do aviso", hidden: true }));
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(aoRemarcar).not.toHaveBeenCalled();
  });

  it("dois toques seguidos em confirmar mandam um pedido só", async () => {
    let soltar!: (v: unknown) => void;
    mocks.rpc.mockReturnValue(new Promise((ok) => (soltar = ok)));
    montar();
    const dialogo = await escolher("10:00");
    const botao = within(dialogo).getByRole("button", { name: "Remarcar para 10:00" });
    // os dois toques chegam no mesmo instante, antes de a tela renderizar o "enviando"
    act(() => {
      botao.click();
      botao.click();
    });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    await act(async () => soltar({ data: { ok: true }, error: null }));
    await waitFor(() => expect(aoRemarcar).toHaveBeenCalledTimes(1));
  });

  it("sem horário livre: frase, e o erro da lista deixa tentar de novo", async () => {
    mocks.lista.mockResolvedValueOnce({ slots: [], notes: [] });
    montar();
    const dialogo = await abrir();
    expect(
      await within(dialogo).findByText("Sem horário livre neste dia. Tente outro dia."),
    ).toBeTruthy();
    cleanup();
    mocks.lista.mockRejectedValueOnce(new Error("rede")).mockResolvedValueOnce({ slots: SLOTS });
    montar();
    const d2 = await abrir();
    expect((await within(d2).findByRole("alert")).textContent).toContain(
      "Não foi possível carregar os horários.",
    );
    fireEvent.click(within(d2).getByRole("button", { name: "Tentar de novo" }));
    expect(await within(d2).findByRole("button", { name: "10:00" })).toBeTruthy();
  });

  it("a lista de um dia antigo não sobrescreve a do dia escolhido depois", async () => {
    let antiga!: (v: unknown) => void;
    mocks.lista
      .mockReturnValueOnce(new Promise((ok) => (antiga = ok)))
      .mockResolvedValueOnce({ slots: [SLOTS[1]], notes: [] });
    montar();
    const dialogo = await abrir();
    fireEvent.change(within(dialogo).getByLabelText("Novo dia"), {
      target: { value: "2099-01-11" },
    });
    expect(await within(dialogo).findByRole("button", { name: "11:00" })).toBeTruthy();
    await act(async () => antiga({ slots: [SLOTS[0]], notes: [] }));
    // a resposta atrasada do primeiro dia foi descartada
    expect(within(dialogo).queryByRole("button", { name: "10:00" })).toBeNull();
    expect(within(dialogo).getByRole("button", { name: "11:00" })).toBeTruthy();
  });
});
