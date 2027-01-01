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
  profissionais: vi.fn(),
  toastOk: vi.fn(),
  toastErro: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { success: mocks.toastOk, error: mocks.toastErro } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (nome: string, args: unknown) => mocks.rpc(nome, args) },
}));
vi.mock("@/lib/availability.functions", () => ({
  getRescheduleAvailability: (a: unknown) => mocks.lista(a),
  listarProfissionaisParaTroca: (a: unknown) => mocks.profissionais(a),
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
    detalhe,
    onCancelar,
    onConfirmar,
  }: {
    aberto: boolean;
    motivo?: string;
    detalhe?: string;
    onCancelar: () => void;
    onConfirmar: () => void;
  }) =>
    aberto ? (
      <div role="alertdialog" aria-label={`aviso ${motivo}`}>
        {detalhe}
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
      fuso="America/Sao_Paulo"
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
  mocks.profissionais.mockReset().mockResolvedValue({
    profissionais: [
      { id: "prof-2", name: "Caio" },
      { id: "prof-3", name: "Duda" },
    ],
  });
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
        _confirmar_intervalo: false,
        _profissional_visto: "prof-1",
        _inicio_visto: "2099-01-09T13:00:00.000Z",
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
    [
      "LOJA_SOMENTE_LEITURA",
      "O plano precisa ser regularizado pela dona. Até lá, só dá para encerrar o que já existe.",
    ],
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
        fuso="America/Sao_Paulo"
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

  it("sessão de pacote perto de outra: mostra as datas e só grava com a confirmação", async () => {
    mocks.rpc
      .mockResolvedValueOnce({
        data: {
          ok: false,
          code: "INTERVALO_SESSOES",
          sessao: "2099-01-05",
          primeira_data: "2099-01-15",
        },
        error: null,
      })
      .mockResolvedValueOnce({ data: { ok: true }, error: null });
    montar();
    const dialogo = await escolher("10:00");
    confirmar(dialogo, "10:00");
    const aviso = await screen.findByRole("alertdialog", { name: "aviso intervalo", hidden: true });
    expect(aviso.textContent).toContain("15/01/2099");
    fireEvent.click(screen.getByRole("button", { name: "Marcar mesmo assim", hidden: true }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(mocks.rpc.mock.calls[1]![1]).toMatchObject({
      _confirmar_intervalo: true,
      _confirmar_expediente: false,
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

// A1b: o MESMO diálogo, para trocar o profissional. A lista de quem pode receber vem do servidor (ativos e que
// atendem o serviço); os horários são os do profissional escolhido; o banco confere de novo (PROFISSIONAL_NAO_ATENDE).
const troca = (profissionalId = "prof-1", inicio = "2099-01-09T13:00:00.000Z") => (
  <RemarcarAtendimento
    fuso="America/Sao_Paulo"
    trocar
    appointmentId="ag-1"
    profissionalId={profissionalId}
    lojaId="loja-1"
    inicio={inicio}
    descricao="Ana às 10:00 (Corte)"
    onRemarcado={aoRemarcar}
  />
);
const montarTroca = () => render(troca());

async function abrirTroca() {
  fireEvent.click(
    screen.getByRole("button", { name: "Trocar profissional de Ana às 10:00 (Corte)" }),
  );
  return await screen.findByRole("dialog", { name: "Trocar profissional" });
}

// WCAG 2.5.3 (rótulo no nome): o nome acessível do botão tem de COMEÇAR pelo texto visível, senão quem comanda por
// voz ("clicar em Trocar profissional") não acerta e o axe reprova (label-content-name-mismatch).
describe("Nome acessível dos botões do detalhe começa pelo texto visível (WCAG 2.5.3)", () => {
  it.each([
    ["Remarcar", () => montar()],
    ["Trocar profissional", () => montarTroca()],
  ])("%s", (visivel, montarTela) => {
    montarTela();
    const botao = screen.getByRole("button", { name: new RegExp(`^${visivel}`) });
    expect(botao.textContent?.trim()).toBe(visivel);
    const nome = botao.getAttribute("aria-label") ?? "";
    expect(nome.toLowerCase().startsWith(visivel.toLowerCase())).toBe(true);
    expect(nome).toContain("Ana às 10:00 (Corte)");
  });
});

describe("Trocar profissional no detalhe", () => {
  it("lista só quem o servidor mandou, e os horários só aparecem depois de escolher o profissional", async () => {
    montarTroca();
    const dialogo = await abrirTroca();
    expect(await within(dialogo).findByRole("button", { name: "Caio" })).toBeTruthy();
    expect(within(dialogo).getByRole("button", { name: "Duda" })).toBeTruthy();
    expect(mocks.profissionais).toHaveBeenCalledWith({ data: { appointmentId: "ag-1" } });
    expect(mocks.lista).not.toHaveBeenCalled();
    expect(within(dialogo).getByText(/Escolha o profissional para ver os horários/)).toBeTruthy();
    expect(within(dialogo).getByRole("button", { name: "Trocar profissional" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("escolher o profissional pede os horários DELE, e confirmar manda o profissional novo ao banco", async () => {
    montarTroca();
    const dialogo = await abrirTroca();
    fireEvent.click(await within(dialogo).findByRole("button", { name: "Caio" }));
    await waitFor(() =>
      expect(mocks.lista).toHaveBeenCalledWith({
        data: { appointmentId: "ag-1", dateISO: "2099-01-09", professionalId: "prof-2" },
      }),
    );
    fireEvent.click(await within(dialogo).findByRole("button", { name: "10:00" }));
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Trocar para Caio às 10:00" }));
    });
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith(
        "brizu_mover_atendimento",
        expect.objectContaining({
          _appointment_id: "ag-1",
          _professional_id: "prof-2",
          _starts_at: SLOTS[0]!.starts_at,
        }),
      ),
    );
    await waitFor(() => expect(aoRemarcar).toHaveBeenCalledTimes(1));
    expect(mocks.toastOk).toHaveBeenCalledWith(
      expect.stringMatching(/Profissional trocado para Caio/),
    );
  });

  it("outra pessoa mudou no meio: manda o que a pessoa viu ao abrir, fecha e avisa", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: false, code: "OUTRA_PESSOA_MUDOU" }, error: null });
    const { rerender } = montarTroca();
    const dialogo = await abrirTroca();
    // a grade relida por trás já mostra o profissional e o horário que a outra pessoa pôs
    rerender(troca("prof-9", "2099-01-09T18:00:00.000Z"));
    fireEvent.click(await within(dialogo).findByRole("button", { name: "Caio" }));
    fireEvent.click(await within(dialogo).findByRole("button", { name: "10:00" }));
    fireEvent.click(within(dialogo).getByRole("button", { name: "Trocar para Caio às 10:00" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      "brizu_mover_atendimento",
      expect.objectContaining({
        _professional_id: "prof-2",
        _profissional_visto: "prof-1",
        _inicio_visto: "2099-01-09T13:00:00.000Z",
      }),
    );
    expect(mocks.toastErro).toHaveBeenCalledWith(
      "Outra pessoa já mudou este atendimento. Confira e tente de novo.",
    );
    expect(aoRemarcar).not.toHaveBeenCalled();
  });

  it("o banco recusa porque o profissional não atende o serviço: frase própria, nada fecha", async () => {
    mocks.rpc.mockResolvedValue({
      data: { ok: false, code: "PROFISSIONAL_NAO_ATENDE" },
      error: null,
    });
    montarTroca();
    const dialogo = await abrirTroca();
    fireEvent.click(await within(dialogo).findByRole("button", { name: "Duda" }));
    fireEvent.click(await within(dialogo).findByRole("button", { name: "10:00" }));
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Trocar para Duda às 10:00" }));
    });
    expect((await within(dialogo).findByRole("alert")).textContent).toMatch(/não faz este serviço/);
    expect(aoRemarcar).not.toHaveBeenCalled();
  });

  it("valor ou duração diferente: pergunta antes de gravar, e a resposta segue pelos avisos seguintes", async () => {
    const troca = {
      valor_atual: 80,
      atual_a_confirmar: false,
      valor_novo: 120,
      tipo_novo: "fixo",
      muda_valor: true,
      minutos_atual: 60,
      minutos_novo: 90,
      muda_minutos: true,
      pago: 0,
    };
    mocks.rpc
      .mockResolvedValueOnce({ data: { ok: false, code: "VALOR_DIFERENTE", troca }, error: null })
      .mockResolvedValueOnce({ data: { ok: false, code: "FORA_DO_EXPEDIENTE" }, error: null });
    montarTroca();
    const dialogo = await abrirTroca();
    fireEvent.click(await within(dialogo).findByRole("button", { name: "Duda" }));
    fireEvent.click(await within(dialogo).findByRole("button", { name: "10:00" }));
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Trocar para Duda às 10:00" }));
    });
    expect(mocks.rpc.mock.calls[0][1]).not.toHaveProperty("_valor");
    fireEvent.click(await screen.findByRole("radio", { name: /^Usar/, hidden: true }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirmar troca", hidden: true }));
    });
    const escolhido = { _valor: "usar", _visto: troca };
    expect(mocks.rpc.mock.calls[1][1]).toMatchObject(escolhido);
    expect(aoRemarcar).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Marcar mesmo assim", hidden: true }));
    });
    expect(mocks.rpc.mock.calls[2][1]).toMatchObject({ ...escolhido, _confirmar_expediente: true });
    expect(aoRemarcar).toHaveBeenCalledOnce();
  });

  it("sem outro profissional que faça o serviço: avisa, sem botão de escolha", async () => {
    mocks.profissionais.mockResolvedValue({ profissionais: [] });
    montarTroca();
    const dialogo = await abrirTroca();
    expect(
      await within(dialogo).findByText(/Nenhum outro profissional ativo faz este serviço/),
    ).toBeTruthy();
  });

  it("a lista de profissionais que falha mostra erro com Tentar de novo", async () => {
    mocks.profissionais.mockRejectedValueOnce(new Error("caiu"));
    montarTroca();
    const dialogo = await abrirTroca();
    expect((await within(dialogo).findByRole("alert")).textContent).toMatch(
      /Não foi possível carregar os profissionais/,
    );
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await within(dialogo).findByRole("button", { name: "Caio" })).toBeTruthy();
  });
});
