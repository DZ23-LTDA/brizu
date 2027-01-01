import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Minha agenda" do profissional: usa a tabela única das ações, mas só as do PRÓPRIO atendimento
// (confirmar, chegou, concluir, faltou). Cancelar, remarcar, QR e desfazer ficam com a gerência. A falta
// pede a mesma confirmação da Agenda e do Hoje (A6; o banco confere de novo: 20261124002985).

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  status: vi.fn(),
  checkin: vi.fn(),
  previa: vi.fn(),
  toastErro: vi.fn(),
  toastOk: vi.fn(),
  situacao: "confirmed" as string,
  chegou: null as string | null,
  // o atendimento começa daqui a tantos minutos (a falta só vale 15 min depois do horário)
  inicioEmMin: -60,
  // a gerência já desfez a falta deste atendimento
  faltaDesfeita: false,
  historico: [] as unknown[],
  leiturasDoHistorico: [] as unknown[],
}));

// o quadro de ausências tem funções de servidor próprias; fora desta prova
vi.mock("@/components/agenda/ausencias", () => ({ Ausencias: () => null }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => ({}) };
  },
  useNavigate: () => vi.fn(),
}));
vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoAtendimento: () => Promise.resolve({ ok: true, pago: null }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({
  toast: { error: mocks.toastErro, success: mocks.toastOk, warning: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: { id: "loja-a", timezone: "America/Sao_Paulo" },
    shopId: "loja-a",
    loading: false,
    precisaEscolher: false,
  }),
}));
vi.mock("@/components/context-switcher", () => ({ ContextSwitcher: () => null }));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("@/lib/financeiro/consumption.functions", () => ({
  setAppointmentStatusServer: (a: unknown) => mocks.status(a),
}));
vi.mock("@/components/agenda/meus-bloqueios", () => ({ MeusBloqueios: () => null }));
vi.mock("@/components/agenda/quick-booking-dialog", () => ({ QuickBookingDialog: () => null }));
vi.mock("@/lib/agenda-v2.functions", () => ({
  checkInPelaEquipe: (a: unknown) => mocks.checkin(a),
}));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({
  previaDaFalta: (a: unknown) => mocks.previa(a),
}));

// quando o atendimento começa, em minutos a partir de agora (padrão: começou há uma hora)
const horario = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args?: unknown) => {
      if (nome === "brizu_historico_do_atendimento") mocks.leiturasDoHistorico.push(args);
      return Promise.resolve(
        nome === "my_professional_records"
          ? { data: [{ id: "pro-a", shop_id: "loja-a", active: true }], error: null }
          : nome === "brizu_historico_do_atendimento"
            ? { data: mocks.historico, error: null }
            : nome === "brizu_atendimentos_com_falta_desfeita"
              ? { data: mocks.faltaDesfeita ? ["ag-1"] : [], error: null }
              : { data: [{ id: "cli-1", name: "Ana" }], error: null },
      );
    },
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        gte: () => q,
        lt: () => q,
        in: () => Promise.resolve({ data: [{ id: "srv-1", name: "Corte" }], error: null }),
        order: () =>
          Promise.resolve({
            data: [
              {
                id: "ag-1",
                starts_at: horario(mocks.inicioEmMin),
                ends_at: horario(mocks.inicioEmMin + 30),
                status: mocks.situacao,
                checked_in_at: mocks.chegou,
                price: 50,
                client_id: "cli-1",
                service_id: "srv-1",
              },
            ],
            error: null,
          }),
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/professional.agenda");

beforeEach(() => {
  mocks.status.mockReset().mockResolvedValue({
    ok: true,
    idempotentHit: false,
    consumptionsCreated: 0,
    falta: { eventId: "evt-1", chargeAmount: 25 },
  });
  mocks.checkin.mockReset().mockResolvedValue({ ok: true, ja_feito: false });
  mocks.previa.mockReset().mockResolvedValue({
    ok: true,
    percent: 50,
    amount: 25,
    precoDoAtendimento: 50,
    jaRegistrada: false,
  });
  mocks.toastErro.mockReset();
  mocks.toastOk.mockReset();
  mocks.situacao = "confirmed";
  mocks.chegou = null;
  mocks.inicioEmMin = -60;
  mocks.faltaDesfeita = false;
  mocks.historico = [];
  mocks.leiturasDoHistorico = [];
});
afterEach(cleanup);

async function abrirMenu() {
  const Tela = mocks.componente!;
  render(<Tela />);
  fireEvent.keyDown(await screen.findByRole("button", { name: /^Mais ações de Ana/ }), {
    key: "Enter",
  });
  return await screen.findAllByRole("menuitem");
}

describe("Minha agenda: histórico do próprio atendimento", () => {
  it("Ver histórico abre e mostra quem fez (o banco decide quem vê); Ocultar fecha", async () => {
    mocks.historico = [
      {
        criado_em: new Date().toISOString(),
        evento: "checkin",
        de: "confirmed",
        para: "confirmed",
        quem: "Rui",
        quem_e_cliente: false,
        origem: "equipe",
        motivo: null,
      },
    ];
    const Tela = mocks.componente!;
    render(<Tela />);
    const abrir = await screen.findByRole("button", { name: /Ver histórico de Ana/ });
    expect(abrir.getAttribute("aria-expanded")).toBe("false");
    // fechado: nenhuma leitura do histórico
    expect(mocks.leiturasDoHistorico).toEqual([]);
    fireEvent.click(abrir);
    expect(await screen.findByText(/Chegada registrada por Rui/)).toBeTruthy();
    // aberto: uma leitura, só daquele atendimento
    expect(mocks.leiturasDoHistorico).toEqual([{ _appointment_id: "ag-1" }]);
    fireEvent.click(screen.getByRole("button", { name: /Ocultar histórico de Ana/ }));
    expect(screen.queryByText(/Chegada registrada por Rui/)).toBeNull();
  });
});

describe("Minha agenda: ações do profissional no próprio atendimento", () => {
  it("confirmado: Chegou em destaque e, no ⋯, só Concluir e Marcar falta (nada de Cancelar, Remarcar ou QR)", async () => {
    const itens = await abrirMenu();
    // com o menu aberto o resto da página fica escondido da leitura de tela (Radix)
    expect(screen.getByRole("button", { name: "Chegou", hidden: true })).toBeTruthy();
    expect(itens.map((i) => i.textContent)).toEqual(["Concluir", "Marcar falta"]);
    expect(
      screen.queryByRole("button", { name: /remarcar|qr|cancelar/i, hidden: true }),
    ).toBeNull();
  });

  it("Chegou registra pela função do banco, uma vez mesmo com toque duplo", async () => {
    let terminar!: (v: unknown) => void;
    mocks.checkin.mockReturnValue(new Promise((ok) => (terminar = ok)));
    const Tela = mocks.componente!;
    render(<Tela />);
    const chegou = await screen.findByRole("button", { name: "Chegou" });
    fireEvent.click(chegou);
    fireEvent.click(chegou);
    expect(mocks.checkin).toHaveBeenCalledTimes(1);
    expect(mocks.checkin).toHaveBeenCalledWith({
      data: { shopId: "loja-a", appointmentId: "ag-1" },
    });
    await act(async () => terminar({ ok: true, ja_feito: false }));
  });

  it("pendente: Confirmar em destaque grava 'confirmed'", async () => {
    mocks.situacao = "pending";
    const Tela = mocks.componente!;
    render(<Tela />);
    const confirmar = await screen.findByRole("button", { name: /^Confirmar agendamento de Ana/ });
    await act(async () => {
      fireEvent.click(confirmar);
    });
    await waitFor(() =>
      expect(mocks.status).toHaveBeenCalledWith({
        data: { shopId: "loja-a", appointmentId: "ag-1", status: "confirmed" },
      }),
    );
  });

  it("Concluir pelo ⋯ grava 'completed' num toque", async () => {
    await abrirMenu();
    await act(async () => {
      fireEvent.click(await screen.findByRole("menuitem", { name: "Concluir" }));
    });
    await waitFor(() =>
      expect(mocks.status).toHaveBeenCalledWith({
        data: { shopId: "loja-a", appointmentId: "ag-1", status: "completed" },
      }),
    );
  });

  it("Marcar falta pede confirmação com a prévia e só grava ao confirmar", async () => {
    await abrirMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Marcar falta de Ana/ }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText(/Ana às .*\(Corte\)/)).toBeTruthy();
    await within(dialogo).findByText(/Cobrança prevista: R\$\s?25,00/);
    expect(mocks.status).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() =>
      expect(mocks.status).toHaveBeenCalledWith({
        data: { shopId: "loja-a", appointmentId: "ag-1", status: "no_show" },
      }),
    );
    await waitFor(() =>
      expect(mocks.toastOk).toHaveBeenCalledWith(expect.stringMatching(/R\$\s?25,00/)),
    );
  });

  it("Voltar na confirmação da falta não grava nada", async () => {
    await abrirMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Marcar falta de Ana/ }));
    const dialogo = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it("o banco recusa (atendimento de outro): avisa e não finge que gravou", async () => {
    mocks.status.mockResolvedValue({ ok: false, code: "NOT_FOUND" });
    await abrirMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Marcar falta de Ana/ }));
    const dialogo = await screen.findByRole("alertdialog");
    await within(dialogo).findByText(/Cobrança prevista/);
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() => expect(mocks.toastErro).toHaveBeenCalled());
    expect(mocks.toastOk).not.toHaveBeenCalled();
  });

  it("antes do horário não oferece Marcar falta (o cliente ainda pode chegar); Chegou e Concluir seguem", async () => {
    mocks.inicioEmMin = 120;
    const itens = await abrirMenu();
    expect(itens.map((i) => i.textContent)).toEqual(["Concluir"]);
    expect(screen.getByRole("button", { name: "Chegou", hidden: true })).toBeTruthy();
  });

  it("dentro da tolerância de 15 minutos depois do início ainda não oferece Marcar falta; passada ela, oferece", async () => {
    mocks.inicioEmMin = -14;
    const dentro = await abrirMenu();
    expect(dentro.map((i) => i.textContent)).toEqual(["Concluir"]);
    cleanup();
    mocks.inicioEmMin = -16;
    const fora = await abrirMenu();
    expect(fora.map((i) => i.textContent)).toEqual(["Concluir", "Marcar falta"]);
  });

  it("falta já desfeita pela gerência: não oferece Marcar falta, mesmo passado o horário", async () => {
    mocks.faltaDesfeita = true;
    const itens = await abrirMenu();
    expect(itens.map((i) => i.textContent)).toEqual(["Concluir"]);
  });

  it("o banco recusa a falta antes do horário ou já desfeita pela gerência: mensagem própria", async () => {
    for (const [code, texto] of [
      ["TOO_EARLY", /depois do horário/i],
      ["REVIEWED", /gerência já desfez/i],
    ] as const) {
      mocks.status.mockResolvedValue({ ok: false, code });
      mocks.toastErro.mockReset();
      cleanup();
      await abrirMenu();
      fireEvent.click(await screen.findByRole("menuitem", { name: /^Marcar falta de Ana/ }));
      const dialogo = await screen.findByRole("alertdialog");
      await within(dialogo).findByText(/Cobrança prevista/);
      await act(async () => {
        fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
      });
      await waitFor(() =>
        expect(mocks.toastErro).toHaveBeenCalledWith(expect.stringMatching(texto)),
      );
    }
  });

  it("cliente que já chegou: Concluir em destaque, sem Marcar falta, sem menu", async () => {
    mocks.chegou = new Date().toISOString();
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByRole("button", { name: "Concluir" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /marcar falta|mais ações/i })).toBeNull();
  });

  it("falta marcada e concluído: só leitura, sem ação (desfazer é da gerência)", async () => {
    for (const situacao of ["no_show", "completed", "canceled"]) {
      mocks.situacao = situacao;
      cleanup();
      const Tela = mocks.componente!;
      render(<Tela />);
      await screen.findByText(/50,00/);
      expect(
        screen.queryByRole("button", { name: /desfazer|concluir|chegou|mais ações/i }),
      ).toBeNull();
    }
  });

  it("antes do dia: o banco recusa, e a frase diz o dia e a quem pedir", async () => {
    mocks.inicioEmMin = 3 * 24 * 60;
    mocks.status.mockResolvedValue({ ok: false, code: "DAY_NOT_REACHED" });
    await abrirMenu();
    await act(async () => {
      fireEvent.click(await screen.findByRole("menuitem", { name: "Concluir" }));
    });
    const dia = new Date(horario(mocks.inicioEmMin)).toLocaleDateString("pt-BR", {
      day: "numeric",
      month: "long",
      timeZone: "America/Sao_Paulo",
    });
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith(
        `Este atendimento é de ${dia}. Você poderá concluir a partir desse dia. Se já atendeu, peça à recepção ou à gerência para concluir.`,
      ),
    );
    expect(mocks.toastOk).not.toHaveBeenCalled();
  });

  it("a dona que atende: lê o aviso antes de concluir fora do dia; Voltar não conclui", async () => {
    mocks.inicioEmMin = 3 * 24 * 60;
    mocks.status.mockImplementation((a: { data: { adiantar?: boolean } }) =>
      Promise.resolve(
        a.data.adiantar
          ? { ok: true, idempotentHit: false, consumptionsCreated: 0 }
          : { ok: false, code: "CONFIRM_EARLY" },
      ),
    );
    await abrirMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Concluir" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toContain("lança a receita e a comissão antes da hora");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.status).toHaveBeenCalledTimes(1);

    cleanup();
    await abrirMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Concluir" }));
    fireEvent.click(await screen.findByRole("button", { name: "Concluir mesmo assim" }));
    await waitFor(() => expect(mocks.toastOk).toHaveBeenCalledTimes(1));
    expect(mocks.status).toHaveBeenLastCalledWith({
      data: { shopId: "loja-a", appointmentId: "ag-1", status: "completed", adiantar: true },
    });
  });
});
