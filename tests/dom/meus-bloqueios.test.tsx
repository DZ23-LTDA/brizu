import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Minha agenda", Bloquear horário: o profissional fecha a PRÓPRIA agenda, vê antes quem está marcado e só
// remove o que lançou (o banco confere de novo: tests/sql/profissional-bloqueia-a-propria-agenda.sql).
const mocks = vi.hoisted(() => ({
  conferir: vi.fn(),
  bloquear: vi.fn(),
  remover: vi.fn(),
  linhas: [] as unknown[],
  falhar: false,
  filtros: [] as Array<[string, unknown]>,
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/agenda-v2.functions", () => ({
  meusMarcadosNoPeriodo: mocks.conferir,
  bloquearMinhaAgenda: mocks.bloquear,
  desbloquearMinhaAgenda: mocks.remover,
}));
vi.mock("@/hooks/use-contexts", () => ({ useUserContexts: () => ({ contexts: [] }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => {
          mocks.filtros.push([coluna, valor]);
          return q;
        },
        gt: () => q,
        order: () =>
          Promise.resolve(
            mocks.falhar
              ? { data: null, error: { message: "rede fora" } }
              : { data: mocks.linhas, error: null },
          ),
      };
      return q;
    },
  },
}));

const { MeusBloqueios } = await import("@/components/agenda/meus-bloqueios");

const NINGUEM = { total: 0, atendimentos: [] };
const marcado = (id: string, cliente: string) => ({
  id,
  starts_at: "2027-01-05T18:00:00Z",
  cliente,
  servico: "Consulta",
  profissional: null,
});
const AGORA = new Date("2027-01-05T16:07:00Z"); // 13:07 em São Paulo

async function abrir() {
  render(<MeusBloqueios professionalId="pro-a" fuso="America/Sao_Paulo" />);
  await screen.findByText("Nenhum de hoje em diante.");
  fireEvent.click(screen.getByRole("button", { name: "Bloquear horário" }));
  return screen.getByRole("dialog");
}
const clicar = (nome: string) => fireEvent.click(screen.getByRole("button", { name: nome }));
/** o botão de gravar diz o intervalo; "Bloquear horário" e "Bloquear mesmo assim" são outros */
const botaoDeBloquear = () => screen.getByRole("button", { name: /^Bloquear($| das | até )/ });
const bloquearNoDialogo = () => fireEvent.click(botaoDeBloquear());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: AGORA });
  mocks.linhas = [];
  mocks.falhar = false;
  mocks.filtros = [];
  mocks.conferir.mockResolvedValue(NINGUEM);
  mocks.bloquear.mockResolvedValue(NINGUEM);
  mocks.remover.mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("o profissional bloqueia a própria agenda", () => {
  it("abrir e confirmar bastam para fechar o resto do dia, no relógio do estabelecimento", async () => {
    await abrir();
    bloquearNoDialogo();
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith("Horário bloqueado.", expect.anything()),
    );
    expect(mocks.bloquear).toHaveBeenCalledExactlyOnceWith({
      data: {
        professionalId: "pro-a",
        startsAt: "2027-01-05T16:00:00.000Z",
        endsAt: "2027-01-06T03:00:00.000Z",
        motivo: "folga",
        qual: undefined,
        detalhe: undefined,
      },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("avisa que a gerência recebe aviso e que a equipe vê o motivo, antes de gravar", async () => {
    const dialogo = await abrir();
    expect(dialogo.textContent).toContain("A gerência recebe um aviso");
    expect(dialogo.textContent).toContain("vê o motivo");
    expect(within(dialogo).queryByLabelText("Para quem")).toBeNull();
  });

  it("com gente marcada, mostra quem é e só grava na confirmação, o mesmo período que mostrou", async () => {
    mocks.conferir.mockResolvedValue({ total: 1, atendimentos: [marcado("a1", "Ana")] });
    mocks.bloquear.mockResolvedValue({ total: 1, atendimentos: [marcado("a1", "Ana")] });
    await abrir();
    bloquearNoDialogo();
    expect((await screen.findByRole("alert")).textContent).toContain("não será cancelado");
    expect(screen.getByText("Ana")).toBeTruthy();
    expect(mocks.bloquear).not.toHaveBeenCalled();
    // a pessoa demorou: o período é o que ela viu
    vi.setSystemTime(new Date("2027-01-05T16:40:00Z"));
    clicar("Bloquear mesmo assim");
    await waitFor(() => expect(mocks.bloquear).toHaveBeenCalledTimes(1));
    expect(mocks.bloquear.mock.calls[0]![0].data.startsAt).toBe("2027-01-05T16:00:00.000Z");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("quem entrou depois da prévia aparece, com o bloqueio já feito", async () => {
    mocks.bloquear.mockResolvedValue({ total: 1, atendimentos: [marcado("a2", "Caio")] });
    await abrir();
    bloquearNoDialogo();
    expect((await screen.findByRole("alert")).textContent).toContain("enquanto você bloqueava");
    expect(screen.getByText("Caio")).toBeTruthy();
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("sem conseguir conferir quem está marcado, não bloqueia", async () => {
    mocks.conferir.mockRejectedValue(new Error("rede"));
    await abrir();
    bloquearNoDialogo();
    expect((await screen.findByRole("alert")).textContent).toContain("Nada foi bloqueado");
    expect(mocks.bloquear).not.toHaveBeenCalled();
  });

  it("um horário: hora invertida é recusada na tela; certa, vai com data e hora", async () => {
    await abrir();
    fireEvent.change(screen.getByLabelText("Quando"), { target: { value: "um_horario" } });
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2027-01-06" } });
    fireEvent.change(screen.getByLabelText("Início"), { target: { value: "15:00" } });
    fireEvent.change(screen.getByLabelText("Fim"), { target: { value: "14:00" } });
    bloquearNoDialogo();
    expect((await screen.findByRole("alert")).textContent).toContain("hora final");
    expect(mocks.conferir).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Fim"), { target: { value: "16:00" } });
    bloquearNoDialogo();
    await waitFor(() => expect(mocks.bloquear).toHaveBeenCalledTimes(1));
    expect(mocks.bloquear.mock.calls[0]![0].data).toMatchObject({
      startsAt: "2027-01-06T18:00:00.000Z",
      endsAt: "2027-01-06T19:00:00.000Z",
    });
  });

  it("a recusa do banco aparece no diálogo, que continua aberto", async () => {
    mocks.bloquear.mockRejectedValue(new Error("Você já bloqueou esse período."));
    await abrir();
    bloquearNoDialogo();
    await waitFor(() => expect(screen.getByRole("alert").textContent).not.toBe(""));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });
});

describe("a lista do que ele bloqueou", () => {
  const linha = {
    id: "b1",
    starts_at: "2027-01-06T15:00:00Z",
    ends_at: "2027-01-06T17:00:00Z",
    title: "Folga",
    reason: null,
  };

  it("lê só o que ele mesmo lançou, na agenda dele", async () => {
    mocks.linhas = [linha];
    render(<MeusBloqueios professionalId="pro-a" fuso="America/Sao_Paulo" />);
    await screen.findByText("06/01/2027, 12:00 às 14:00");
    expect(mocks.filtros).toEqual([
      ["professional_id", "pro-a"],
      ["pelo_profissional", true],
    ]);
  });

  it("remove depois de confirmar", async () => {
    mocks.linhas = [linha];
    render(<MeusBloqueios professionalId="pro-a" fuso="America/Sao_Paulo" />);
    fireEvent.click(await screen.findByRole("button", { name: /Remover o bloqueio Folga/ }));
    expect(mocks.remover).not.toHaveBeenCalled();
    await act(async () => clicar("Remover bloqueio"));
    expect(mocks.remover).toHaveBeenCalledWith({ data: { id: "b1" } });
  });

  it("a gerência removeu antes: diz o motivo e relê a lista", async () => {
    mocks.linhas = [linha];
    mocks.remover.mockRejectedValue(new Error("já foi removido"));
    render(<MeusBloqueios professionalId="pro-a" fuso="America/Sao_Paulo" />);
    fireEvent.click(await screen.findByRole("button", { name: /Remover o bloqueio Folga/ }));
    mocks.linhas = [];
    await act(async () => clicar("Remover bloqueio"));
    expect(screen.getByRole("alert").textContent).not.toBe("");
    expect(await screen.findByText("Nenhum de hoje em diante.")).toBeTruthy();
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("falha ao carregar não vira lista vazia, e dá para tentar de novo", async () => {
    mocks.falhar = true;
    render(<MeusBloqueios professionalId="pro-a" fuso="America/Sao_Paulo" />);
    expect((await screen.findByRole("alert")).textContent).toContain("Não deu para carregar");
    expect(screen.queryByText("Nenhum de hoje em diante.")).toBeNull();
    mocks.falhar = false;
    clicar("Tentar de novo");
    await screen.findByText("Nenhum de hoje em diante.");
  });
});

describe("os dois toques da pausa", () => {
  async function comChaves(pausa: boolean, folga: boolean) {
    render(
      <MeusBloqueios professionalId="pro-a" fuso="America/Sao_Paulo" pausa={pausa} folga={folga} />,
    );
    await screen.findByText("Nenhum de hoje em diante.");
  }

  it("folga desligada: ficam a pausa e o 'Não atendo até', sem o formulário completo", async () => {
    await comChaves(true, false);
    expect(screen.getByRole("button", { name: "Pausa de 30 min" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Não atendo até…" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Bloquear horário" })).toBeNull();
  });

  it("tudo desligado: nenhum botão de bloquear", async () => {
    await comChaves(false, false);
    expect(screen.queryByRole("button", { name: /Pausa|atendo|Bloquear/ })).toBeNull();
  });

  it("um toque fecha os próximos 30 minutos, sem abrir nada", async () => {
    await comChaves(true, false);
    clicar("Pausa de 30 min");
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith("Horário bloqueado.", expect.anything()),
    );
    expect(mocks.bloquear).toHaveBeenCalledExactlyOnceWith({
      data: {
        professionalId: "pro-a",
        startsAt: "2027-01-05T16:07:00.000Z",
        endsAt: "2027-01-05T16:37:00.000Z",
        motivo: "pausa",
        qual: undefined,
        detalhe: undefined,
      },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("perto da meia-noite, a pausa para no fim do dia do estabelecimento", async () => {
    vi.setSystemTime(new Date("2027-01-06T02:45:00Z")); // 23:45 em São Paulo
    await comChaves(true, false);
    clicar("Pausa de 30 min");
    await waitFor(() => expect(mocks.bloquear).toHaveBeenCalledTimes(1));
    expect(mocks.bloquear.mock.calls[0]![0].data.endsAt).toBe("2027-01-06T03:00:00.000Z");
  });

  it("com gente marcada, a pausa mostra quem é antes de gravar", async () => {
    mocks.conferir.mockResolvedValue({ total: 1, atendimentos: [marcado("a1", "Ana")] });
    await comChaves(true, false);
    clicar("Pausa de 30 min");
    expect(await screen.findByText("Ana")).toBeTruthy();
    expect(mocks.bloquear).not.toHaveBeenCalled();
    clicar("Bloquear mesmo assim");
    await waitFor(() => expect(mocks.bloquear).toHaveBeenCalledTimes(1));
    expect(mocks.bloquear.mock.calls[0]![0].data.motivo).toBe("pausa");
  });

  it("a recusa do toque rápido aparece num aviso", async () => {
    mocks.bloquear.mockRejectedValue(new Error("O estabelecimento não deixa."));
    await comChaves(true, false);
    clicar("Pausa de 30 min");
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledTimes(1));
  });

  it("'Não atendo até' grava de agora até a hora escolhida e recusa hora passada", async () => {
    await comChaves(true, false);
    clicar("Não atendo até…");
    fireEvent.change(screen.getByLabelText("Não atendo até"), { target: { value: "13:00" } });
    bloquearNoDialogo();
    expect((await screen.findByRole("alert")).textContent).toContain("depois de agora");
    fireEvent.change(screen.getByLabelText("Não atendo até"), { target: { value: "14:00" } });
    bloquearNoDialogo();
    await waitFor(() => expect(mocks.bloquear).toHaveBeenCalledTimes(1));
    expect(mocks.bloquear.mock.calls[0]![0].data).toMatchObject({
      startsAt: "2027-01-05T16:07:00.000Z",
      endsAt: "2027-01-05T17:00:00.000Z",
      motivo: "pausa",
    });
  });
});

describe("o botão diz o intervalo, e dá para desfazer", () => {
  it("o resto de hoje aparece no próprio botão", async () => {
    await abrir();
    expect(botaoDeBloquear().textContent).toBe("Bloquear das 13:00 até o fim do dia");
  });

  it("'Desfazer' no aviso remove o que acabou de ser lançado", async () => {
    mocks.bloquear.mockResolvedValue({ ...NINGUEM, id: "b-novo" });
    await abrir();
    bloquearNoDialogo();
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalled());
    const opcoes = mocks.toast.success.mock.calls[0]![1] as {
      action: { label: string; onClick: () => void };
    };
    expect(opcoes.action.label).toBe("Desfazer");
    await act(async () => opcoes.action.onClick());
    expect(mocks.remover).toHaveBeenCalledExactlyOnceWith({ data: { id: "b-novo" } });
    expect(mocks.toast.success).toHaveBeenLastCalledWith("Bloqueio removido.");
  });
});
