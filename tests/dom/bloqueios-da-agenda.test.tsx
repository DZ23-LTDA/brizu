import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { hojeNaLoja, somarDias } from "@/lib/shop-clock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  papel: "owner" as string | null,
  lendo: false,
  erro: false,
  recarregar: vi.fn(),
  conferir: vi.fn(),
  criar: vi.fn(),
  remover: vi.fn(),
  conferirSemanal: vi.fn(),
  criarSemanal: vi.fn(),
  encerrar: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: mocks.papel ? [{ kind: "admin", shopId: "loja-a", role: mocks.papel }] : [],
    loading: mocks.lendo,
    erro: mocks.erro,
    recarregar: mocks.recarregar,
  }),
}));
vi.mock("@/lib/agenda-v2.functions", () => ({
  atendimentosNoBloqueio: mocks.conferir,
  createScheduleBlock: mocks.criar,
  deleteScheduleBlock: mocks.remover,
  atendimentosNoBloqueioSemanal: mocks.conferirSemanal,
  createWeeklyBlock: mocks.criarSemanal,
  endWeeklyBlock: mocks.encerrar,
}));

const { AVISO_BLOQUEIO_SEM_INTERNET, BlocksPanel } =
  await import("@/components/agenda/blocks-panel");

const bloco = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  professional_id: "p1",
  starts_at: "2099-01-05T03:00:00Z",
  ends_at: "2099-01-20T03:00:00Z",
  title: "Férias",
  reason: null as string | null,
  professional: { name: "Bia" },
  pelo_profissional: false,
  serie_id: null as string | null,
  serie: null as {
    dia_da_semana: number;
    inicio: string | null;
    fim: string | null;
    vale_ate: string | null;
    encerrada_em: string | null;
  } | null,
  ...extra,
});
const onChange = vi.fn();
const onVerDia = vi.fn();
function montar(blocks: ReturnType<typeof bloco>[] = [], fuso = "America/Sao_Paulo") {
  render(
    <BlocksPanel
      fuso={fuso}
      shopId="loja-a"
      blocks={blocks}
      professionals={[{ id: "p1", name: "Bia" }]}
      onChange={onChange}
      onVerDia={onVerDia}
    />,
  );
}
function conexao(ligada: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => ligada });
  window.dispatchEvent(new Event(ligada ? "online" : "offline"));
}
const mudar = (rotulo: string, value: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value } });
const clicar = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

/** férias da Bia de 05/01 a 19/01/2099 */
function preencherFerias() {
  clicar("Novo");
  mudar("Para quem", "p1");
  mudar("De", "2099-01-05");
  mudar("Até", "2099-01-19");
}
const PERIODO = {
  shopId: "loja-a",
  professionalId: "p1",
  startsAt: "2099-01-05T03:00:00.000Z",
  endsAt: "2099-01-20T03:00:00.000Z",
};
const MARCADO = {
  id: "a1",
  starts_at: "2099-01-06T17:30:00Z",
  cliente: "Ana",
  servico: "Massagem",
  profissional: "Bia",
};

beforeEach(() => {
  mocks.papel = "owner";
  mocks.lendo = false;
  mocks.erro = false;
  mocks.recarregar.mockReset();
  mocks.conferir.mockReset().mockResolvedValue({ total: 0, atendimentos: [] });
  mocks.criar.mockReset().mockResolvedValue({ total: 0, atendimentos: [] });
  mocks.remover.mockReset().mockResolvedValue({ ok: true });
  mocks.conferirSemanal.mockReset().mockResolvedValue({ total: 0, atendimentos: [] });
  mocks.criarSemanal.mockReset().mockResolvedValue({ total: 0, atendimentos: [] });
  mocks.encerrar.mockReset().mockResolvedValue({ ok: true });
  mocks.toast.success.mockReset();
  onChange.mockReset();
  onVerDia.mockReset();
  conexao(true);
});
afterEach(() => {
  cleanup();
  conexao(true);
});

describe("lançar bloqueio", () => {
  it("diz o que foi lançado pelo próprio profissional, com o motivo, e a gerência pode remover", () => {
    mocks.papel = "manager";
    montar([
      bloco("b1", { title: "Médico", reason: "volto às 16h", pelo_profissional: true }),
      bloco("b2"),
    ]);
    expect(screen.getAllByText("Lançado pelo próprio profissional.")).toHaveLength(1);
    expect(screen.getByText("volto às 16h")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Excluir o bloqueio Médico/ })).toBeTruthy();
  });

  it("férias de 15 dias num lançamento só, sem ninguém marcado", async () => {
    montar();
    preencherFerias();
    clicar("Bloquear");
    await waitFor(() => expect(mocks.criar).toHaveBeenCalledTimes(1));
    expect(mocks.conferir).toHaveBeenCalledWith({ data: PERIODO });
    expect(mocks.criar.mock.calls[0][0].data).toMatchObject({ ...PERIODO, motivo: "ferias" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.toast.success).toHaveBeenCalledWith("Bloqueio criado.");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("loja de Manaus: o dia inteiro vai de meia-noite a meia-noite de lá, e as horas são as de lá", async () => {
    mocks.conferir.mockResolvedValue({ total: 1, atendimentos: [MARCADO] });
    montar(
      [bloco("b1", { starts_at: "2099-02-05T16:00:00Z", ends_at: "2099-02-05T17:00:00Z" })],
      "America/Manaus",
    );
    expect(screen.getByText(/05\/02\/2099, 12:00 às 13:00/)).toBeTruthy();
    preencherFerias();
    clicar("Bloquear");
    expect(await screen.findByText("06/01/2099 às 13:30, Massagem, com Bia")).toBeTruthy();
    clicar("Bloquear mesmo assim");
    await waitFor(() => expect(mocks.criar).toHaveBeenCalledTimes(1));
    expect(mocks.criar.mock.calls[0][0].data).toMatchObject({
      startsAt: "2099-01-05T04:00:00.000Z",
      endsAt: "2099-01-20T04:00:00.000Z",
    });
  });

  it("com atendimentos marcados: mostra quem são e só bloqueia depois do sim", async () => {
    mocks.conferir.mockResolvedValue({ total: 3, atendimentos: [MARCADO] });
    montar();
    preencherFerias();
    clicar("Bloquear");
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toContain("Há 3 atendimentos marcados neste período.");
    expect(aviso.textContent).toContain("Nada será cancelado");
    const lista = screen.getByRole("list", { name: "Atendimentos marcados no período" });
    expect(within(lista).getByText("Ana")).toBeTruthy();
    expect(within(lista).getByText("06/01/2099 às 14:30, Massagem, com Bia")).toBeTruthy();
    expect(screen.getByText("E mais 2.")).toBeTruthy();
    expect(mocks.criar).not.toHaveBeenCalled();
    clicar("Bloquear mesmo assim");
    await waitFor(() => expect(mocks.criar).toHaveBeenCalledTimes(1));
  });

  it("Voltar não bloqueia e guarda o que foi preenchido", async () => {
    mocks.conferir.mockResolvedValue({ total: 1, atendimentos: [MARCADO] });
    montar();
    preencherFerias();
    clicar("Bloquear");
    await screen.findByText(/Há 1 atendimento marcado/);
    clicar("Voltar");
    expect(screen.getByLabelText("Até")).toHaveProperty("value", "2099-01-19");
    expect(mocks.criar).not.toHaveBeenCalled();
  });

  it("não deu para conferir quem está marcado: não bloqueia", async () => {
    mocks.conferir.mockRejectedValue(new Error("falhou"));
    montar();
    preencherFerias();
    clicar("Bloquear");
    expect((await screen.findByRole("alert")).textContent).toContain("Nada foi bloqueado.");
    expect(mocks.criar).not.toHaveBeenCalled();
  });

  it("valida antes de falar com o servidor", async () => {
    montar();
    preencherFerias();
    mudar("Até", "2099-01-01");
    clicar("Bloquear");
    expect((await screen.findByRole("alert")).textContent).toContain("A data final");
    mudar("Até", "2099-01-19");
    mudar("Motivo", "outro");
    clicar("Bloquear");
    expect((await screen.findByRole("alert")).textContent).toBe("Escreva o motivo.");
    expect(mocks.conferir).not.toHaveBeenCalled();
  });

  it("um dia, com hora de início e fim", async () => {
    montar();
    clicar("Novo");
    mudar("Motivo", "outro");
    mudar("Qual o motivo?", "Almoço");
    mudar("Quando", "um_dia");
    mudar("Data", "2099-01-05");
    fireEvent.click(screen.getByLabelText("Dia inteiro"));
    clicar("Bloquear");
    await waitFor(() => expect(mocks.criar).toHaveBeenCalledTimes(1));
    expect(mocks.criar.mock.calls[0][0].data).toMatchObject({
      motivo: "outro",
      qual: "Almoço",
      professionalId: undefined,
      startsAt: "2099-01-05T15:00:00.000Z",
      endsAt: "2099-01-05T16:00:00.000Z",
    });
  });

  it("sem internet: avisa e não chama o servidor", async () => {
    montar();
    preencherFerias();
    act(() => conexao(false));
    clicar("Bloquear");
    expect((await screen.findByRole("alert")).textContent).toBe(AVISO_BLOQUEIO_SEM_INTERNET);
    expect(mocks.conferir).not.toHaveBeenCalled();
  });

  it("recusa do banco: frase em português no diálogo, que continua aberto", async () => {
    mocks.criar.mockRejectedValue({ code: "42501", message: "row-level security policy" });
    montar();
    preencherFerias();
    clicar("Bloquear");
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toMatch(/permissão/);
    expect(aviso.textContent).not.toMatch(/row-level/);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("reserva que entra entre a prévia e o Bloquear", () => {
  const ENTROU = { ...MARCADO, id: "a2", cliente: "Caio", starts_at: "2099-01-07T02:30:00Z" };

  it("prévia vazia: o bloqueio fica, e a tela mostra quem entrou com o caminho para o dia", async () => {
    mocks.criar.mockResolvedValue({ total: 1, atendimentos: [ENTROU] });
    montar();
    preencherFerias();
    clicar("Bloquear");
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toContain("1 atendimento foi marcado enquanto você bloqueava");
    expect(screen.getByRole("dialog", { name: "Bloqueio criado" })).toBeTruthy();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(mocks.toast.success).not.toHaveBeenCalled();
    // 23:30 do dia 6 na loja: o dia é o da loja, não o de UTC
    clicar("Ver na agenda: Caio, 06/01/2099 às 23:30");
    expect(onVerDia).toHaveBeenCalledWith("2099-01-06");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("mostra só quem a pessoa ainda não tinha visto", async () => {
    mocks.conferir.mockResolvedValue({ total: 1, atendimentos: [MARCADO] });
    mocks.criar.mockResolvedValue({ total: 2, atendimentos: [MARCADO, ENTROU] });
    montar();
    preencherFerias();
    clicar("Bloquear");
    await screen.findByText(/Há 1 atendimento marcado/);
    clicar("Bloquear mesmo assim");
    const lista = await screen.findByRole("list", { name: "Atendimentos que entraram no período" });
    expect(within(lista).getByText("Caio")).toBeTruthy();
    expect(within(lista).queryByText("Ana")).toBeNull();
    expect(mocks.criar).toHaveBeenCalledTimes(1);
    clicar("Fechar");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("os mesmos que já tinham aparecido não viram aviso de novo", async () => {
    mocks.conferir.mockResolvedValue({ total: 1, atendimentos: [MARCADO] });
    mocks.criar.mockResolvedValue({ total: 1, atendimentos: [MARCADO] });
    montar();
    preencherFerias();
    clicar("Bloquear");
    await screen.findByText(/Há 1 atendimento marcado/);
    clicar("Bloquear mesmo assim");
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Bloqueio criado."));
  });

  it("entrou fora das primeiras da lista: o total avisa", async () => {
    mocks.conferir.mockResolvedValue({ total: 73, atendimentos: [MARCADO] });
    mocks.criar.mockResolvedValue({ total: 74, atendimentos: [MARCADO] });
    montar();
    preencherFerias();
    clicar("Bloquear");
    await screen.findByText(/Há 73 atendimentos marcados/);
    clicar("Bloquear mesmo assim");
    expect(await screen.findByText("E mais 1. Confira na agenda.")).toBeTruthy();
  });
});

describe("toda semana", () => {
  const COMECA = somarDias(hojeNaLoja(new Date(), "America/Sao_Paulo"), 10);
  const ACABA = somarDias(COMECA, 60);
  function preencherFolga() {
    clicar("Novo");
    mudar("Motivo", "folga");
    mudar("Para quem", "p1");
    mudar("Quando", "toda_semana");
    mudar("Dia da semana", "1");
    mudar("A partir de", COMECA);
  }
  const SERIE = { shopId: "loja-a", professionalId: "p1", diaDaSemana: 1, valeDe: COMECA };

  it("folga de toda segunda, sem data para acabar, num lançamento só", async () => {
    montar();
    preencherFolga();
    expect(screen.queryByLabelText("Até")).toBeNull();
    clicar("Bloquear");
    await waitFor(() => expect(mocks.criarSemanal).toHaveBeenCalledTimes(1));
    expect(mocks.conferirSemanal).toHaveBeenCalledWith({ data: SERIE });
    expect(mocks.criarSemanal.mock.calls[0][0].data).toMatchObject({ ...SERIE, motivo: "folga" });
    expect(mocks.criar).not.toHaveBeenCalled();
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
  });

  it("com data para acabar e com hora", async () => {
    montar();
    preencherFolga();
    fireEvent.click(screen.getByLabelText("Sem data para acabar"));
    mudar("Até", ACABA);
    fireEvent.click(screen.getByLabelText("Dia inteiro"));
    clicar("Bloquear");
    await waitFor(() => expect(mocks.criarSemanal).toHaveBeenCalledTimes(1));
    expect(mocks.criarSemanal.mock.calls[0][0].data).toMatchObject({
      ...SERIE,
      valeAte: ACABA,
      inicio: "12:00",
      fim: "13:00",
    });
  });

  it("mostra quem já está marcado nessas datas antes de bloquear", async () => {
    mocks.conferirSemanal.mockResolvedValue({ total: 1, atendimentos: [MARCADO] });
    montar();
    preencherFolga();
    clicar("Bloquear");
    await screen.findByText(/Há 1 atendimento marcado/);
    expect(mocks.criarSemanal).not.toHaveBeenCalled();
    clicar("Bloquear mesmo assim");
    await waitFor(() => expect(mocks.criarSemanal).toHaveBeenCalledTimes(1));
  });

  const folga = (n: number) =>
    bloco(`f${n}`, {
      title: "Folga",
      starts_at: `2099-01-${String(5 + 7 * n).padStart(2, "0")}T03:00:00Z`,
      ends_at: `2099-01-${String(6 + 7 * n).padStart(2, "0")}T03:00:00Z`,
      serie_id: "s1",
      serie: { dia_da_semana: 1, inicio: null, fim: null, vale_ate: null, encerrada_em: null },
    });

  it("a lista mostra uma linha por repetição, e encerrar pede confirmação", async () => {
    montar([folga(0), folga(1), bloco("b1")]);
    expect(screen.getAllByText("Folga")).toHaveLength(1);
    expect(
      screen.getByText("Toda segunda-feira, dia inteiro, sem data para acabar, Bia"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Encerrar a repetição Folga/ }));
    expect(mocks.encerrar).not.toHaveBeenCalled();
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toContain("As que já passaram continuam no histórico.");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Encerrar a repetição" }));
    await waitFor(() => expect(mocks.encerrar).toHaveBeenCalledWith({ data: { serieId: "s1" } }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
  });

  it("dá para liberar uma data só, sem encerrar a repetição", async () => {
    montar([folga(0), folga(1)]);
    fireEvent.click(
      screen.getByRole("button", { name: "Excluir o bloqueio Folga, 12/01/2099, dia inteiro" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Remover bloqueio" }));
    await waitFor(() => expect(mocks.remover).toHaveBeenCalledWith({ data: { id: "f1" } }));
    expect(mocks.encerrar).not.toHaveBeenCalled();
  });

  const hoje = (extra: Record<string, unknown> = {}) => ({
    ...folga(0),
    id: "hoje",
    starts_at: new Date(Date.now() - 3_600_000).toISOString(),
    ends_at: new Date(Date.now() + 3_600_000).toISOString(),
    ...extra,
  });

  it("encerrar no próprio dia: diz antes e depois que hoje continua bloqueado", async () => {
    montar([hoje(), folga(1)]);
    fireEvent.click(screen.getByRole("button", { name: /^Encerrar a repetição Folga/ }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toContain("O bloqueio de hoje já começou e continua valendo.");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Encerrar a repetição" }));
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith(
        "Repetição encerrada. Hoje continua bloqueado.",
      ),
    );
  });

  it("encerrar antes da data: não fala de hoje", async () => {
    montar([folga(0)]);
    fireEvent.click(screen.getByRole("button", { name: /^Encerrar a repetição Folga/ }));
    expect((await screen.findByRole("alertdialog")).textContent).not.toContain("hoje");
  });

  it("encerrada hoje: a lista diz isso, sem o botão de encerrar, e dá para liberar a data", () => {
    const serie = { ...folga(0).serie!, encerrada_em: "2026-12-25T12:00:00Z" };
    montar([hoje({ serie })]);
    expect(
      screen.getByText("Repetição encerrada. O bloqueio de hoje vale até terminar."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Encerrar a repetição/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Excluir o bloqueio Folga/ })).toBeTruthy();
  });

  it("a recepção vê a folga, sem os botões", () => {
    mocks.papel = "reception";
    montar([folga(0)]);
    expect(screen.getByText(/Toda segunda-feira/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("lista de bloqueios", () => {
  it("mostra o período inteiro, quem é e o detalhe; esconde o que já acabou", () => {
    montar([
      bloco("b1", { reason: "Volta dia 20" }),
      bloco("velho", { title: "Folga antiga", ends_at: "2020-01-01T03:00:00Z" }),
    ]);
    expect(screen.getByText("05/01/2099 a 19/01/2099, dia inteiro, Bia")).toBeTruthy();
    expect(screen.getByText("Volta dia 20")).toBeTruthy();
    expect(screen.queryByText("Folga antiga")).toBeNull();
  });

  it("a marca interna do Google ou do feriado não aparece como detalhe", () => {
    montar([bloco("b1", { reason: "gcal:evt-9" })]);
    expect(screen.queryByText(/gcal/)).toBeNull();
    // o compromisso continua no Google: daqui não se remove
    expect(screen.getByText(/Veio da agenda do Google/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Excluir/ })).toBeNull();
  });

  it("feriado fechado continua com o botão de remover", () => {
    montar([bloco("b1", { reason: "feriado_nacional:2099-01-05" })]);
    expect(screen.getByRole("button", { name: /^Excluir/ })).toBeTruthy();
  });

  it("vazia", () => {
    montar();
    expect(screen.getByText("Nenhum bloqueio de hoje em diante.")).toBeTruthy();
  });

  it.each(["reception", "professional"])("%s vê a lista e o aviso, sem os botões", (papel) => {
    mocks.papel = papel;
    montar([bloco("b1")]);
    expect(screen.getByText(/Sem permissão para lançar bloqueios\. Peça à dona/)).toBeTruthy();
    expect(screen.getByText("Férias")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("enquanto o papel carrega: nem botão nem 'sem permissão'", () => {
    mocks.papel = null;
    mocks.lendo = true;
    montar([bloco("b1")]);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/Sem permissão/)).toBeNull();
  });

  it("não deu para ler o papel: diz isso e tenta de novo", () => {
    mocks.papel = null;
    mocks.erro = true;
    montar([bloco("b1")]);
    expect(screen.queryByText(/Sem permissão/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(mocks.recarregar).toHaveBeenCalledTimes(1);
  });

  it.each(["owner", "admin", "manager"])("%s lança e remove", async (papel) => {
    mocks.papel = papel;
    montar([bloco("b1")]);
    fireEvent.click(screen.getByRole("button", { name: /^Excluir o bloqueio Férias/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Remover bloqueio" }));
    await waitFor(() => expect(mocks.remover).toHaveBeenCalledWith({ data: { id: "b1" } }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
  });
});
