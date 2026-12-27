/**
 * Tela "Repetir" da Agenda (R021): a pessoa escolhe a frequência e quantas
 * vezes, vê ANTES cada data com o que conflita (decidido pelo banco), confirma
 * por data os avisos e vê o que foi criado e o que ficou de fora, e por quê.
 * Aqui: a tela manda ao servidor só as confirmações marcadas, cada uma na sua
 * lista, e explica cada estado (recusa da série, quantidade inválida, erro de
 * rede, nada para criar, resposta atrasada de uma abertura anterior).
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prever: vi.fn(),
  criar: vi.fn(),
}));
vi.mock("@/lib/agenda-v2.functions", () => ({
  // o "Chegou" do detalhe (useRegistrarChegada) importa isto junto com a Agenda
  checkInPelaEquipe: () => Promise.resolve({ ok: true, ja_feito: false }),
  previewRecurringAppointments: mocks.prever,
  createRecurringAppointments: mocks.criar,
}));

const { RepetirAtendimento } = await import("@/components/agenda/repetir-atendimento");

const ATEND = "11111111-1111-4111-8111-111111111111";
// 10:00 em São Paulo (13:00 UTC), semanas seguidas
const D1 = "2027-03-09T13:00:00.000Z";
const D2 = "2027-03-16T13:00:00.000Z";
const D3 = "2027-03-23T13:00:00.000Z";
const D4 = "2027-03-31T13:00:00.000Z";

function data(
  ordem: number,
  starts_at: string,
  extra: { avisos?: string[]; recusa?: string | null; ultimo?: boolean } = {},
) {
  return {
    ordem,
    starts_at,
    ends_at: starts_at.replace("13:00", "14:00"),
    ultimo_dia_do_mes: extra.ultimo ?? false,
    avisos: extra.avisos ?? [],
    recusa: extra.recusa ?? null,
  };
}

const PREVIA = [
  data(1, D1),
  data(2, D2, { recusa: "feriado" }),
  data(3, D3, { avisos: ["fora_do_expediente", "conflito_google"] }),
  data(4, D4, { avisos: ["conflito_google"], ultimo: true }),
];

const onCriadas = vi.fn();

function montar(fuso = "America/Sao_Paulo") {
  render(
    <RepetirAtendimento
      appointmentId={ATEND}
      descricao="Ana às 10:00 (Corte)"
      onCriadas={onCriadas}
      fuso={fuso}
    />,
  );
}

async function abrirEVerDatas(quantidade = "4", frequencia = "Toda semana") {
  fireEvent.click(screen.getByRole("button", { name: "Repetir" }));
  fireEvent.click(await screen.findByLabelText(frequencia));
  fireEvent.change(screen.getByLabelText("Quantas vezes (de 1 a 52)"), {
    target: { value: quantidade },
  });
  fireEvent.click(screen.getByRole("button", { name: "Ver datas" }));
}

beforeEach(() => {
  mocks.prever.mockReset().mockResolvedValue({ ok: true, datas: PREVIA });
  mocks.criar.mockReset();
  onCriadas.mockReset();
});
afterEach(cleanup);

describe("Agenda: Repetir atendimento", () => {
  it("mostra cada data com o que conflita antes de criar", async () => {
    montar();
    await abrirEVerDatas();
    const lista = await screen.findByRole("list", { name: "Datas da repetição" });
    const itens = within(lista).getAllByRole("listitem");
    expect(itens).toHaveLength(4);
    expect(within(itens[0]!).getByText("Livre.")).toBeInTheDocument();
    expect(
      within(itens[1]!).getByText(/Não será criada: feriado, estabelecimento fechado/),
    ).toBeInTheDocument();
    expect(
      within(itens[2]!).getByText(
        /fora do expediente do estabelecimento e compromisso na agenda do Google/,
      ),
    ).toBeInTheDocument();
    expect(within(itens[3]!).getByText("último dia do mês")).toBeInTheDocument();
    expect(mocks.prever).toHaveBeenCalledWith({
      data: { parentId: ATEND, freq: "WEEKLY", count: 4 },
    });
    // só a livre entra sem confirmação
    expect(screen.getByRole("button", { name: "Criar 1 agendamento" })).toBeEnabled();
  });

  it("a prévia mostra a hora da loja: 09:00 em Manaus", async () => {
    montar("America/Manaus");
    await abrirEVerDatas();
    const lista = await screen.findByRole("list", { name: "Datas da repetição" });
    expect(within(lista).getAllByRole("listitem")[0]).toHaveTextContent("09/03/2027, 09:00");
  });

  it("manda só as confirmações marcadas, cada aviso na sua lista, e mostra o resultado", async () => {
    mocks.criar.mockResolvedValue({
      ok: true,
      created: 2,
      criadas: [
        { appointment_id: "a1", starts_at: D1, ultimo_dia_do_mes: false },
        { appointment_id: "a3", starts_at: D3, ultimo_dia_do_mes: false },
      ],
      skipped: [
        { starts_at: D2, reason: "feriado" },
        { starts_at: D4, reason: "conflito_google" },
        // o plano caiu no meio da série (2450): a reserva recusa com shop_read_only
        { starts_at: D1, reason: "shop_read_only" },
      ],
    });
    montar();
    await abrirEVerDatas();
    const lista = await screen.findByRole("list", { name: "Datas da repetição" });
    // confirma só a 3ª (fora do expediente + Google); a 4ª fica sem marcar
    const caixa = within(within(lista).getAllByRole("listitem")[2]!).getByRole("checkbox", {
      name: "Marcar mesmo assim",
    });
    fireEvent.click(caixa);
    fireEvent.click(screen.getByRole("button", { name: "Criar 2 agendamentos" }));
    await waitFor(() => expect(mocks.criar).toHaveBeenCalledTimes(1));
    expect(mocks.criar).toHaveBeenCalledWith({
      data: {
        parentId: ATEND,
        freq: "WEEKLY",
        count: 4,
        confirmarExpedienteEm: [D3],
        confirmarGoogleEm: [D3],
      },
    });
    expect(await screen.findByText("2 agendamentos criados.")).toBeInTheDocument();
    const fora = screen.getByRole("list", { name: "Datas que ficaram de fora" });
    expect(within(fora).getByText(/feriado, estabelecimento fechado/)).toBeInTheDocument();
    expect(within(fora).getByText(/compromisso no Google \(não confirmado\)/)).toBeInTheDocument();
    expect(
      within(fora).getByText(/não está aceitando novos agendamentos agora/),
    ).toBeInTheDocument();
    // a agenda só recarrega ao fechar: o resultado fica legível até lá
    expect(onCriadas).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    expect(onCriadas).toHaveBeenCalledTimes(1);
  });

  it("o mensal mostra o último dia do mês também no resultado", async () => {
    mocks.prever.mockResolvedValue({ ok: true, datas: [data(1, D4, { ultimo: true })] });
    mocks.criar.mockResolvedValue({
      ok: true,
      created: 1,
      criadas: [{ appointment_id: "a4", starts_at: D4, ultimo_dia_do_mes: true }],
      skipped: [],
    });
    montar();
    await abrirEVerDatas("1", "Todo mês (mesmo dia)");
    expect(mocks.prever).toHaveBeenCalledWith({
      data: { parentId: ATEND, freq: "MONTHLY", count: 1 },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Criar 1 agendamento" }));
    const criados = await screen.findByRole("list", { name: "Agendamentos criados" });
    expect(within(criados).getByText(/\(último dia do mês\)/)).toBeInTheDocument();
  });

  it("recusa da série (já é recorrente) aparece em português, sem lista", async () => {
    mocks.prever.mockRejectedValue(new Error("JA_RECORRENTE"));
    montar();
    await abrirEVerDatas();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Este atendimento já tem repetições.",
    );
    expect(screen.queryByRole("list", { name: "Datas da repetição" })).toBeNull();
  });

  it("quantidade fora de 1 a 52: o botão trava e a tela explica", async () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Repetir" }));
    const campo = await screen.findByLabelText("Quantas vezes (de 1 a 52)");
    fireEvent.change(campo, { target: { value: "53" } });
    expect(screen.getByRole("button", { name: "Ver datas" })).toBeDisabled();
    expect(screen.getByText("Escolha de 1 a 52 repetições.")).toBeInTheDocument();
    expect(campo).toHaveAttribute("aria-invalid", "true");
    expect(mocks.prever).not.toHaveBeenCalled();
  });

  it("quantidade que não é número inteiro (4.9, 1e2) não vira outra escondida", async () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Repetir" }));
    const campo = await screen.findByLabelText("Quantas vezes (de 1 a 52)");
    for (const valor of ["4.9", "1e2"]) {
      fireEvent.change(campo, { target: { value: valor } });
      expect(screen.getByRole("button", { name: "Ver datas" })).toBeDisabled();
      expect(campo).toHaveAttribute("aria-invalid", "true");
    }
    expect(mocks.prever).not.toHaveBeenCalled();
  });

  it("nenhuma data para criar: o botão diz e fica travado", async () => {
    mocks.prever.mockResolvedValue({
      ok: true,
      datas: [data(1, D1, { recusa: "ocupado" }), data(2, D2, { avisos: ["conflito_google"] })],
    });
    montar();
    await abrirEVerDatas("2");
    expect(await screen.findByRole("button", { name: "Nenhuma data para criar" })).toBeDisabled();
  });

  it("erro de rede ao criar: aviso com Tentar de novo, que repete o mesmo pedido", async () => {
    mocks.criar
      .mockRejectedValueOnce(new Error("recorrencia_falhou"))
      .mockResolvedValueOnce({ ok: true, created: 1, criadas: [], skipped: [] });
    montar();
    await abrirEVerDatas();
    fireEvent.click(await screen.findByRole("button", { name: "Criar 1 agendamento" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não deu para concluir agora.");
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(mocks.criar).toHaveBeenCalledTimes(2));
    expect(mocks.criar.mock.calls[1]![0]).toEqual(mocks.criar.mock.calls[0]![0]);
  });

  it("série já criada (resposta anterior perdida): a tela avisa e a agenda recarrega", async () => {
    mocks.criar
      .mockRejectedValueOnce(new Error("recorrencia_falhou"))
      .mockRejectedValueOnce(new Error("JA_RECORRENTE"));
    montar();
    await abrirEVerDatas();
    fireEvent.click(await screen.findByRole("button", { name: "Criar 1 agendamento" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não deu para concluir agora.");
    expect(onCriadas).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Ao fechar, a agenda mostra a série."),
    );
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
    expect(onCriadas).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(onCriadas).toHaveBeenCalledTimes(1));
  });

  it("criação que termina depois de fechar e reabrir: só recarrega ao fechar de novo", async () => {
    let soltar!: (v: unknown) => void;
    mocks.criar.mockReturnValueOnce(new Promise((ok) => (soltar = ok)));
    montar();
    await abrirEVerDatas();
    fireEvent.click(await screen.findByRole("button", { name: "Criar 1 agendamento" }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Repetir" }));
    await screen.findByRole("button", { name: "Ver datas" });
    soltar({ ok: true, created: 1, criadas: [], skipped: [] });
    await new Promise((r) => setTimeout(r, 20));
    // o diálogo reaberto continua montado e a agenda ainda não recarregou
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onCriadas).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(onCriadas).toHaveBeenCalledTimes(1));
  });

  it("criação que termina com o diálogo fechado recarrega na hora", async () => {
    let soltar!: (v: unknown) => void;
    mocks.criar.mockReturnValueOnce(new Promise((ok) => (soltar = ok)));
    montar();
    await abrirEVerDatas();
    fireEvent.click(await screen.findByRole("button", { name: "Criar 1 agendamento" }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    soltar({ ok: true, created: 1, criadas: [], skipped: [] });
    await waitFor(() => expect(onCriadas).toHaveBeenCalledTimes(1));
  });

  it("erro de uma criação que termina com o diálogo fechado também recarrega", async () => {
    let falhar!: (e: unknown) => void;
    mocks.criar.mockReturnValueOnce(new Promise((_, erro) => (falhar = erro)));
    montar();
    await abrirEVerDatas();
    fireEvent.click(await screen.findByRole("button", { name: "Criar 1 agendamento" }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    falhar(new Error("Failed to fetch"));
    await waitFor(() => expect(onCriadas).toHaveBeenCalledTimes(1));
  });

  it("resposta atrasada de uma abertura anterior não entra na atual", async () => {
    let soltar!: (v: unknown) => void;
    mocks.prever.mockReturnValueOnce(new Promise((ok) => (soltar = ok)));
    montar();
    await abrirEVerDatas();
    // fecha e abre de novo antes da resposta
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Repetir" }));
    await screen.findByRole("button", { name: "Ver datas" });
    soltar({ ok: true, datas: PREVIA });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("list", { name: "Datas da repetição" })).toBeNull();
    expect(screen.getByRole("button", { name: "Ver datas" })).toBeInTheDocument();
  });

  it("pelo teclado: Tab chega na caixa de confirmação e no botão de criar", async () => {
    montar();
    await abrirEVerDatas();
    await screen.findByRole("list", { name: "Datas da repetição" });
    const usuario = userEvent.setup();
    const caixa = screen.getAllByRole("checkbox", { name: "Marcar mesmo assim" })[0]!;
    for (let i = 0; i < 30 && document.activeElement !== caixa; i++) await usuario.tab();
    expect(document.activeElement).toBe(caixa);
    await usuario.keyboard(" ");
    expect(caixa).toHaveAttribute("data-state", "checked");
    expect(screen.getByRole("button", { name: "Criar 2 agendamentos" })).toBeEnabled();
  });
});
