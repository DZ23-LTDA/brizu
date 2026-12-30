import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Agenda: as ações de cada situação vêm da tabela única (src/lib/agenda/acoes-da-situacao.ts): UMA
// ação principal, o resto no "⋯". Faltou, Cancelado e Concluído não concluem (mexeria em receita,
// comissão e fidelidade); o banco também recusa (tests/sql/concluir-atendimento-encerrado.sql).

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  loja: { id: "loja-a", timezone: "America/Sao_Paulo", name: "Loja A" },
  status: vi.fn(),
  checkin: vi.fn(),
  registrar: vi.fn(),
  previa: vi.fn(),
  pago: vi.fn(),
  toastErro: vi.fn(),
  toastOk: vi.fn(),
  toastAviso: vi.fn(),
  rpc: vi.fn(),
  updates: 0,
  // false = recepção: a Agenda não oferece desfazer chegada nem falta
  gerencia: true,
}));

const inicio = new Date();
inicio.setHours(15, 0, 0, 0);
const fim = new Date(inicio.getTime() + 30 * 60000);
const AGENDAMENTO = {
  id: "ag-1",
  starts_at: inicio.toISOString(),
  ends_at: fim.toISOString(),
  status: "confirmed" as string,
  price: 80,
  professional_id: "prof-1",
  professional: { name: "Bia" },
  service: { name: "Corte" },
  client: { id: "cli-1", name: "Ana", phone: "11999999999" },
};

// o quadro de ausências tem funções de servidor próprias; fora desta prova
vi.mock("@/components/agenda/ausencias", () => ({ Ausencias: () => null }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => ({}) };
  },
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/components/lgpd/pedido-no-balcao", () => ({ PedidoNoBalcao: () => null }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: mocks.loja.id, loading: false }),
}));
vi.mock("@/hooks/use-gerencia-da-loja", () => ({ useGerenciaDaLoja: () => mocks.gerencia }));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastErro,
    success: mocks.toastOk,
    info: vi.fn(),
    warning: mocks.toastAviso,
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/financeiro/entitlements", () => ({
  fetchEntitlements: () => Promise.resolve(null),
}));
vi.mock("@/lib/agenda-v2.functions", () => ({
  // o "Chegou" do detalhe (useRegistrarChegada) importa isto junto com a Agenda
  checkInPelaEquipe: (...a: unknown[]) => mocks.checkin(...a),
  desfazerChegada: () => Promise.resolve({ ok: true }),
  listScheduleBlocks: () => Promise.resolve([]),
}));
vi.mock("@/lib/barber-notifications.functions", () => ({
  sendPostServiceSurvey: () => Promise.resolve({}),
}));
vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoAtendimento: (a: unknown) => mocks.pago(a),
}));
vi.mock("@/lib/financeiro/consumption.functions", () => ({
  setAppointmentStatusServer: (a: unknown) => mocks.status(a),
}));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({
  recordNoShow: (a: unknown) => mocks.registrar(a),
  previaDaFalta: (a: unknown) => mocks.previa(a),
  faltasSemRegistro: () => Promise.resolve({ ok: true, faltas: [], truncado: false }),
  desfazerFalta: () => Promise.resolve({ ok: true, ja_desfeita: false }),
  JANELA_FALTAS_SEM_REGISTRO_DIAS: 60,
  applyCancellationPolicy: () => Promise.resolve({ amount: 0, percent: 0 }),
}));
// a linha do tempo vira um botão por atendimento (abre o detalhe, como o clique no cartão)
vi.mock("@/components/agenda/timeline-day", () => ({
  TimelineDay: ({
    appointments,
    onApptClick,
    onApptMove,
  }: {
    appointments: Array<{ id: string; client?: { name: string } | null }>;
    onApptClick: (id: string) => void;
    onApptMove: (id: string, profId: string, time: string) => void;
  }) => (
    <div>
      {appointments.map((a) => (
        <span key={a.id}>
          <button type="button" onClick={() => onApptClick(a.id)}>
            abrir {a.client?.name}
          </button>
          {/* o arrastar da grade: solta no profissional prof-2 às 16:00 */}
          <button type="button" onClick={() => onApptMove(a.id, "prof-2", "16:00")}>
            mover {a.client?.name}
          </button>
        </span>
      ))}
    </div>
  ),
}));
vi.mock("@/components/agenda/week-view", () => ({ WeekView: () => null }));
vi.mock("@/components/agenda/month-view", () => ({ MonthView: () => null }));
vi.mock("@/components/agenda/blocks-panel", () => ({ BlocksPanel: () => null }));
vi.mock("@/components/agenda/agenda-side-panel", () => ({ AgendaSidePanel: () => null }));
vi.mock("@/components/agenda/quick-booking-dialog", () => ({ QuickBookingDialog: () => null }));
vi.mock("@/components/agenda/pagamento-do-agendamento", () => ({
  PagamentoDoAgendamento: () => null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      // expediente cadastrado (8h-22h todo dia): o aviso do expediente é o de sempre
      const EXPEDIENTE = Array.from({ length: 7 }, (_, d) => ({
        weekday: d,
        opens_at: "08:00:00",
        closes_at: "22:00:00",
        closed: false,
        break_start: null,
        break_end: null,
      }));
      const resposta = () => ({
        data:
          tabela === "appointments" ? [AGENDAMENTO] : tabela === "business_hours" ? EXPEDIENTE : [],
        error: null,
      });
      const q: Record<string, unknown> = {};
      for (const m of [
        "select",
        "eq",
        "neq",
        "gte",
        "gt",
        "lt",
        "lte",
        "in",
        "is",
        "not",
        "order",
        "limit",
      ]) {
        q[m] = () => q;
      }
      q.update = () => {
        mocks.updates += 1;
        return q;
      };
      q.maybeSingle = () => Promise.resolve({ data: null, error: null });
      q.single = () => Promise.resolve({ data: null, error: null });
      q.then = (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
        Promise.resolve(resposta()).then(ok, erro);
      return q;
    },
    rpc: (nome: string, args: unknown) => mocks.rpc(nome, args),
  },
}));

vi.mock("@/lib/availability.functions", () => ({
  getRescheduleAvailability: () =>
    Promise.resolve({
      slots: [
        {
          starts_at: "2099-01-10T14:00:00.000Z",
          ends_at: "2099-01-10T14:30:00.000Z",
          professional_id: "prof-1",
          professional_name: "Bia",
          label: "11:00",
        },
      ],
    }),
}));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve({}),
}));

await import("@/routes/_authenticated/admin/agenda");

/** o botão de cancelar só abre depois da conferência do valor pago online */
const liberado = (caixa: HTMLElement) =>
  waitFor(() =>
    expect(
      (within(caixa).getByRole("button", { name: "Cancelar atendimento" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );

beforeEach(() => {
  // sem valor pago online, salvo quando o teste disser
  mocks.pago.mockReset().mockResolvedValue({ ok: true, pago: null });
  mocks.checkin.mockReset().mockResolvedValue({ ok: true, ja_feito: false });
  mocks.rpc.mockReset().mockResolvedValue({ data: [], error: null });
  mocks.updates = 0;
  // o banco grava o evento junto com a falta e o servidor devolve o valor gravado
  mocks.status.mockReset().mockResolvedValue({
    ok: true,
    idempotentHit: false,
    falta: { eventId: "evt-1", chargeAmount: 40 },
  });
  mocks.registrar.mockReset().mockResolvedValue({ ok: true, eventId: "evt-1" });
  mocks.previa.mockReset().mockResolvedValue({
    ok: true,
    percent: 50,
    amount: 40,
    precoDoAtendimento: 80,
    jaRegistrada: false,
  });
  mocks.toastErro.mockReset();
  mocks.toastOk.mockReset();
});
afterEach(cleanup);

async function abrirDetalhe() {
  const Tela = mocks.componente!;
  render(<Tela />);
  fireEvent.click(await screen.findByRole("button", { name: "abrir Ana" }));
  return await screen.findByRole("dialog", { name: "Detalhes do atendimento" });
}

async function abrirQuadro() {
  const Tela = mocks.componente!;
  render(<Tela />);
  const aba = await screen.findByRole("tab", { name: "Por situação" });
  // o Radix abre a aba no pressionar do mouse
  fireEvent.mouseDown(aba, { button: 0 });
  fireEvent.click(aba);
  return await screen.findByRole("group", { name: /Ana/ });
}

/** Abre o "⋯" do atendimento e devolve os nomes dos itens do menu. */
async function itensDoMenu(dentro: HTMLElement): Promise<string[]> {
  const mais = within(dentro).getByRole("button", { name: /^Mais ações de Ana/ });
  // o menu abre pelo teclado (o jsdom não faz o toque do Radix)
  fireEvent.keyDown(mais, { key: "Enter" });
  const itens = await screen.findAllByRole("menuitem");
  return itens.map((i) => i.textContent ?? "");
}

describe("Agenda: a tabela única das ações por situação", () => {
  it("detalhe de pending: Confirmar em destaque; Chegou, Marcar falta e Cancelar no ⋯; sem Concluir", async () => {
    AGENDAMENTO.status = "pending";
    const detalhe = await abrirDetalhe();
    // no desktop o detalhe segue como caixa centrada (a folha inferior é só do celular)
    expect(detalhe.className).toContain("left-[50%]");
    expect(detalhe.className).not.toContain("rounded-t-xl");
    expect(
      detalhe.querySelector("[data-acao-principal]")?.getAttribute("data-acao-principal"),
    ).toBe("confirmar");
    expect(within(detalhe).queryByRole("button", { name: "Concluir" })).toBeNull();
    expect(await itensDoMenu(detalhe)).toEqual(["Chegou", "Marcar falta", "Cancelar"]);
  });

  it("detalhe de confirmed: Chegou em destaque; Concluir, Marcar falta e Cancelar no ⋯", async () => {
    AGENDAMENTO.status = "confirmed";
    const detalhe = await abrirDetalhe();
    expect(
      detalhe.querySelector("[data-acao-principal]")?.getAttribute("data-acao-principal"),
    ).toBe("chegou");
    expect(await itensDoMenu(detalhe)).toEqual(["Concluir", "Marcar falta", "Cancelar"]);
  });

  it("Concluir antes do dia: avisa, e só conclui em Concluir mesmo assim", async () => {
    AGENDAMENTO.status = "confirmed";
    mocks.status.mockImplementation((a: { data: { adiantar?: boolean } }) =>
      Promise.resolve(
        a.data.adiantar
          ? { ok: true, idempotentHit: false, consumptionsCreated: 0 }
          : { ok: false, code: "CONFIRM_EARLY" },
      ),
    );
    await itensDoMenu(await abrirDetalhe());
    fireEvent.click(await screen.findByRole("menuitem", { name: "Concluir" }));
    const aviso = await screen.findByRole("alertdialog", { name: "Concluir antes do dia?" });
    expect(aviso.textContent).toContain("lança a receita e a comissão antes da hora");
    expect(mocks.toastErro).not.toHaveBeenCalled();
    expect(mocks.toastOk).not.toHaveBeenCalled();
    fireEvent.click(within(aviso).getByRole("button", { name: "Concluir mesmo assim" }));
    await waitFor(() => expect(mocks.toastOk).toHaveBeenCalledTimes(1));
    expect(mocks.status).toHaveBeenLastCalledWith({
      data: { shopId: "loja-a", appointmentId: "ag-1", status: "completed", adiantar: true },
    });
  });

  it.each(["no_show", "canceled", "completed"])(
    "detalhe de %s não tem Concluir, Marcar falta, Cancelar nem ⋯",
    async (status) => {
      AGENDAMENTO.status = status;
      const detalhe = await abrirDetalhe();
      expect(detalhe.querySelector("[data-acao-principal]")).toBeNull();
      expect(within(detalhe).queryByRole("button", { name: /^Mais ações/ })).toBeNull();
      expect(within(detalhe).queryByRole("button", { name: "Concluir" })).toBeNull();
      expect(within(detalhe).queryByRole("button", { name: "Marcar falta" })).toBeNull();
      expect(within(detalhe).queryByRole("button", { name: "Cancelar" })).toBeNull();
    },
  );

  it("Chegou (check-in feito): Concluir em destaque, só Cancelar no ⋯ (cliente que chegou não vira falta)", async () => {
    AGENDAMENTO.status = "confirmed";
    (AGENDAMENTO as { checked_in_at?: string | null }).checked_in_at = new Date().toISOString();
    try {
      const detalhe = await abrirDetalhe();
      expect(
        detalhe.querySelector("[data-acao-principal]")?.getAttribute("data-acao-principal"),
      ).toBe("concluir");
      expect(await itensDoMenu(detalhe)).toEqual(["Cancelar"]);
    } finally {
      (AGENDAMENTO as { checked_in_at?: string | null }).checked_in_at = null;
    }
  });

  it.each([
    ["pending", false],
    ["confirmed", true],
    ["completed", true],
    ["canceled", false],
    ["no_show", false],
  ])("detalhe de %s: Abrir comanda aparece? %s", async (status, aparece) => {
    AGENDAMENTO.status = status;
    const detalhe = await abrirDetalhe();
    const botao = within(detalhe).queryByRole("button", { name: /^Abrir comanda de Ana às/ });
    expect(botao !== null).toBe(aparece);
  });

  it.each([
    ["no_show", "Faltou"],
    ["canceled", "Cancelado"],
    ["completed", "Concluído"],
  ])("Por situação: o cartão em %s (%s) não tem ação", async (status) => {
    AGENDAMENTO.status = status;
    const cartao = await abrirQuadro();
    expect(within(cartao).queryByRole("button")).toBeNull();
  });

  it.each([
    ["pending", "Confirmar"],
    ["confirmed", "Chegou"],
  ])("Por situação: o cartão em %s tem só %s, nunca Concluir", async (status, rotulo) => {
    AGENDAMENTO.status = status;
    const cartao = await abrirQuadro();
    const botoes = within(cartao).getAllByRole("button");
    expect(botoes).toHaveLength(1);
    expect(botoes[0].textContent).toBe(rotulo);
  });

  it.each([
    [true, "a gerência vê"],
    [false, "a recepção não vê"],
  ])(
    "Chegou no detalhe: Desfazer chegada (%s: %s), como o banco (brizu_desfazer_chegada)",
    async (gerencia) => {
      AGENDAMENTO.status = "confirmed";
      (AGENDAMENTO as { checked_in_at?: string | null }).checked_in_at = new Date().toISOString();
      mocks.gerencia = gerencia;
      try {
        const detalhe = await abrirDetalhe();
        const botao = within(detalhe).queryByRole("button", { name: "Desfazer chegada" });
        expect(botao !== null).toBe(gerencia);
      } finally {
        mocks.gerencia = true;
        (AGENDAMENTO as { checked_in_at?: string | null }).checked_in_at = null;
      }
    },
  );

  it.each([
    [true, "a gerência vê"],
    [false, "a recepção não vê"],
  ])(
    "Faltou no detalhe: Desfazer falta (%s: %s), como o banco (brizu_desfazer_falta)",
    async (gerencia) => {
      AGENDAMENTO.status = "no_show";
      mocks.gerencia = gerencia;
      try {
        const detalhe = await abrirDetalhe();
        const botao = within(detalhe).queryByRole("button", { name: "Desfazer falta" });
        expect(botao !== null).toBe(gerencia);
      } finally {
        mocks.gerencia = true;
      }
    },
  );

  it.each([
    [true, "a gerência vê o botão"],
    [false, "a recepção só lê a data"],
  ])(
    "Concluído com pedido de avaliação marcado: 'Pedir avaliação de novo' (%s: %s)",
    async (gerencia) => {
      AGENDAMENTO.status = "completed";
      (AGENDAMENTO as { survey_sent_at?: string | null }).survey_sent_at = "2026-12-24T15:00:00Z";
      mocks.gerencia = gerencia;
      try {
        const detalhe = await abrirDetalhe();
        expect(within(detalhe).getByText(/Pedido de avaliação em 24\/12\/2026/)).toBeTruthy();
        const botao = within(detalhe).queryByRole("button", { name: "Pedir avaliação de novo" });
        expect(botao !== null).toBe(gerencia);
      } finally {
        mocks.gerencia = true;
        (AGENDAMENTO as { survey_sent_at?: string | null }).survey_sent_at = null;
      }
    },
  );

  it("Concluído sem pedido marcado: nada de avaliação no detalhe", async () => {
    AGENDAMENTO.status = "completed";
    (AGENDAMENTO as { survey_sent_at?: string | null }).survey_sent_at = null;
    const detalhe = await abrirDetalhe();
    expect(within(detalhe).queryByText(/Pedido de avaliação em/)).toBeNull();
    expect(within(detalhe).queryByRole("button", { name: "Pedir avaliação de novo" })).toBeNull();
  });

  it("Chegou (check-in feito, ainda confirmado): o cartão fica em Chegou e tem Concluir", async () => {
    AGENDAMENTO.status = "confirmed";
    (AGENDAMENTO as { checked_in_at?: string | null }).checked_in_at = new Date().toISOString();
    try {
      const cartao = await abrirQuadro();
      expect(cartao.getAttribute("aria-label")).toMatch(/Chegou/);
      expect(within(cartao).getByRole("button", { name: "Concluir" })).toBeTruthy();
    } finally {
      (AGENDAMENTO as { checked_in_at?: string | null }).checked_in_at = null;
    }
  });
  it("Chegou no detalhe chama o mesmo check-in da equipe do Hoje, com a loja e o id", async () => {
    AGENDAMENTO.status = "confirmed";
    const detalhe = await abrirDetalhe();
    await act(async () => {
      fireEvent.click(detalhe.querySelector("[data-acao-principal=chegou]")!);
    });
    await waitFor(() =>
      expect(mocks.checkin).toHaveBeenCalledWith({
        data: { shopId: "loja-a", appointmentId: "ag-1" },
      }),
    );
    expect(mocks.toastOk).toHaveBeenCalledWith("Chegada registrada");
  });
  it("dois toques em Chegou enquanto a chamada não volta valem um só", async () => {
    AGENDAMENTO.status = "confirmed";
    let terminar!: (v: { ok: true; ja_feito: boolean }) => void;
    mocks.checkin.mockReturnValue(new Promise((r) => (terminar = r)));
    const detalhe = await abrirDetalhe();
    const chegou = detalhe.querySelector("[data-acao-principal=chegou]")!;
    fireEvent.click(chegou);
    fireEvent.click(chegou);
    expect(mocks.checkin).toHaveBeenCalledTimes(1);
    await act(async () => terminar({ ok: true, ja_feito: false }));
  });
  it("barbeiro sozinho: Confirmado → ⋯ → Concluir conclui num toque no menu, sem Chegou e sem confirmação", async () => {
    AGENDAMENTO.status = "confirmed";
    const detalhe = await abrirDetalhe();
    fireEvent.keyDown(within(detalhe).getByRole("button", { name: /^Mais ações de Ana/ }), {
      key: "Enter",
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole("menuitem", { name: "Concluir" }));
    });
    await waitFor(() =>
      expect(mocks.status).toHaveBeenCalledWith({
        data: { shopId: "loja-a", appointmentId: "ag-1", status: "completed" },
      }),
    );
    // um toque só: nada de check-in no caminho, nem caixa de confirmação
    expect(mocks.checkin).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  async function pedirCancelamento() {
    AGENDAMENTO.status = "confirmed";
    const detalhe = await abrirDetalhe();
    fireEvent.keyDown(within(detalhe).getByRole("button", { name: /^Mais ações de Ana/ }), {
      key: "Enter",
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /^Cancelar o atendimento de Ana/ }),
    );
    return await screen.findByRole("alertdialog");
  }

  it("Cancelar pede confirmação com o nome e a hora, foco em Voltar e botão de perigo; nada grava antes", async () => {
    const caixa = await pedirCancelamento();
    expect(within(caixa).getByText("Cancelar este atendimento?")).toBeTruthy();
    expect(within(caixa).getByText(/Ana às .*\(Corte\)/)).toBeTruthy();
    // o foco começa em "Voltar", nunca no botão destrutivo
    await waitFor(() =>
      expect(document.activeElement).toBe(within(caixa).getByRole("button", { name: "Voltar" })),
    );
    expect(within(caixa).getByRole("button", { name: "Cancelar atendimento" }).className).toContain(
      "bg-destructive",
    );
    // sem a prévia de cobrança da falta
    expect(mocks.previa).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it("Cancelar: confirmar grava o cancelamento", async () => {
    const caixa = await pedirCancelamento();
    await liberado(caixa);
    await act(async () => {
      fireEvent.click(within(caixa).getByRole("button", { name: "Cancelar atendimento" }));
    });
    await waitFor(() =>
      expect(mocks.status).toHaveBeenCalledWith({
        data: { shopId: "loja-a", appointmentId: "ag-1", status: "canceled" },
      }),
    );
  });

  it("Cancelar: Voltar desiste e não grava nada", async () => {
    const caixa = await pedirCancelamento();
    fireEvent.click(within(caixa).getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it("valor pago online: a dona escolhe devolver, e a decisão vai no MESMO pedido de cancelar", async () => {
    mocks.pago.mockResolvedValue({
      ok: true,
      pago: { saldoCentavos: 1500, pagamentoId: "pag-1" },
    });
    mocks.status.mockResolvedValue({ ok: true, idempotentHit: false, devolucao: "devolvida" });
    const caixa = await pedirCancelamento();
    fireEvent.click(await within(caixa).findByRole("button", { name: "Cancelar e devolver" }));
    await waitFor(() => expect(mocks.status).toHaveBeenCalledTimes(1));
    expect(mocks.status).toHaveBeenCalledWith({
      data: {
        shopId: "loja-a",
        appointmentId: "ag-1",
        status: "canceled",
        devolver: { pagamentoId: "pag-1", saldoCentavos: 1500 },
      },
    });
  });

  it("valor pago online: manter cancela e não devolve nada", async () => {
    mocks.pago.mockResolvedValue({
      ok: true,
      pago: { saldoCentavos: 1500, pagamentoId: "pag-1" },
    });
    const caixa = await pedirCancelamento();
    fireEvent.click(
      await within(caixa).findByRole("button", { name: "Cancelar e manter o valor" }),
    );
    await waitFor(() => expect(mocks.status).toHaveBeenCalledTimes(1));
    expect(mocks.status.mock.calls[0]![0].data).not.toHaveProperty("devolver");
  });
});

describe("Agenda: confirmar na hora e carregamento", () => {
  it("o cartão muda antes da resposta do servidor", async () => {
    AGENDAMENTO.status = "pending";
    mocks.status.mockReturnValue(new Promise(() => {}));
    const cartao = await abrirQuadro();
    fireEvent.click(within(cartao).getByText("Confirmar", { selector: "button" }));
    expect(await screen.findByText("Chegou", { selector: "button" })).toBeTruthy();
    expect(screen.queryByText("Confirmar", { selector: "button" })).toBeNull();
    expect(mocks.toastOk).not.toHaveBeenCalled();
  });

  it.each([
    ["sem rede", () => Promise.reject(new Error("rede"))],
    ["recusado", () => Promise.resolve({ ok: false, code: "INVALID_STATE" })],
  ])("%s: volta a Confirmar e avisa", async (_caso, resposta) => {
    AGENDAMENTO.status = "pending";
    mocks.status.mockImplementation(resposta);
    const cartao = await abrirQuadro();
    fireEvent.click(within(cartao).getByText("Confirmar", { selector: "button" }));
    await waitFor(() => expect(mocks.toastErro).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Confirmar", { selector: "button" })).toBeTruthy();
    expect(screen.queryByText("Chegou", { selector: "button" })).toBeNull();
  });

  it("sem rede no detalhe: ele fica aberto, ainda com Confirmar", async () => {
    AGENDAMENTO.status = "pending";
    mocks.status.mockRejectedValue(new Error("rede"));
    const detalhe = await abrirDetalhe();
    fireEvent.click(within(detalhe).getByText("Confirmar", { selector: "button" }));
    await waitFor(() => expect(mocks.toastErro).toHaveBeenCalledTimes(1));
    expect(await within(detalhe).findByText("Confirmar", { selector: "button" })).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Detalhes do atendimento" })).toBeTruthy();
  });

  it("carregando mostra o esqueleto, anunciado por um status", async () => {
    AGENDAMENTO.status = "pending";
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.getByRole("status", { name: "Carregando a agenda" })).toBeTruthy();
    expect(screen.getByTestId("esqueleto-da-agenda-dia")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "abrir Ana" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Carregando a agenda" })).toBeNull();
  });
});
