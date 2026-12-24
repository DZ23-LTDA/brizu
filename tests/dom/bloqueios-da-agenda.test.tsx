import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  papel: "owner" as string | null,
  lendo: false,
  erro: false,
  recarregar: vi.fn(),
  conferir: vi.fn(),
  criar: vi.fn(),
  remover: vi.fn(),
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
  ...extra,
});
const onChange = vi.fn();
function montar(blocks: ReturnType<typeof bloco>[] = [], fuso = "America/Sao_Paulo") {
  render(
    <BlocksPanel
      fuso={fuso}
      shopId="loja-a"
      blocks={blocks}
      professionals={[{ id: "p1", name: "Bia" }]}
      onChange={onChange}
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
  mocks.criar.mockReset().mockResolvedValue({ ok: true });
  mocks.remover.mockReset().mockResolvedValue({ ok: true });
  mocks.toast.success.mockReset();
  onChange.mockReset();
  conexao(true);
});
afterEach(() => {
  cleanup();
  conexao(true);
});

describe("lançar bloqueio", () => {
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
  });

  it("vazia", () => {
    montar();
    expect(screen.getByText("Nenhum bloqueio de hoje em diante.")).toBeTruthy();
  });

  it.each(["manager", "reception", "professional"])(
    "%s vê a lista e o aviso, sem os botões",
    (papel) => {
      mocks.papel = papel;
      montar([bloco("b1")]);
      expect(screen.getByText(/Sem permissão para lançar bloqueios\. Peça à dona/)).toBeTruthy();
      expect(screen.getByText("Férias")).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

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

  it.each(["owner", "admin"])("%s lança e remove", async (papel) => {
    mocks.papel = papel;
    montar([bloco("b1")]);
    fireEvent.click(screen.getByRole("button", { name: /^Excluir o bloqueio Férias/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Remover bloqueio" }));
    await waitFor(() => expect(mocks.remover).toHaveBeenCalledWith({ data: { id: "b1" } }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
  });
});
