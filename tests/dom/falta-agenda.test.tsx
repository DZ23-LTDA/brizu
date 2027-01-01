import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Agenda: marcar falta pelo detalhe do atendimento pede confirmação e registra a falta para
// cobrança pelo MESMO caminho do "Hoje" (marcarFalta). Só o id vai ao servidor da cobrança.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  loja: { id: "loja-a", timezone: "America/Sao_Paulo", name: "Loja A" },
  status: vi.fn(),
  registrar: vi.fn(),
  previa: vi.fn(),
  toastErro: vi.fn(),
  toastOk: vi.fn(),
  toastAviso: vi.fn(),
  rpc: vi.fn(),
  updates: 0,
}));

const inicio = new Date();
inicio.setHours(15, 0, 0, 0);
const fim = new Date(inicio.getTime() + 30 * 60000);
const AGENDAMENTO = {
  id: "ag-1",
  starts_at: inicio.toISOString(),
  ends_at: fim.toISOString(),
  status: "confirmed",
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
vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoAtendimento: () => Promise.resolve({ ok: true, pago: null }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/components/lgpd/pedido-no-balcao", () => ({ PedidoNoBalcao: () => null }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: mocks.loja.id, loading: false }),
}));
// a dona/gerência: os desfazer da Agenda aparecem (a recepção não os vê)
vi.mock("@/hooks/use-gerencia-da-loja", () => ({ useGerenciaDaLoja: () => true }));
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
  checkInPelaEquipe: () => Promise.resolve({ ok: true, ja_feito: false }),
  listScheduleBlocks: () => Promise.resolve([]),
}));
vi.mock("@/lib/barber-notifications.functions", () => ({
  sendPostServiceSurvey: () => Promise.resolve({}),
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

await import("@/routes/_authenticated/admin/agenda");

beforeEach(() => {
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

async function abrirConfirmacaoPeloDetalhe() {
  const Tela = mocks.componente!;
  render(<Tela />);
  fireEvent.click(await screen.findByRole("button", { name: "abrir Ana" }));
  const detalhe = await screen.findByRole("dialog");
  // "Marcar falta" fica no "⋯" do detalhe (tabela única das ações); o menu abre pelo teclado
  fireEvent.keyDown(within(detalhe).getByRole("button", { name: /^Mais ações de Ana/ }), {
    key: "Enter",
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: /^Marcar falta de Ana/ }));
  return await screen.findByRole("alertdialog");
}

describe("Agenda: marcar falta", () => {
  it("o botão de falta do detalhe abre a confirmação com a prévia, sem gravar nada", async () => {
    const dialogo = await abrirConfirmacaoPeloDetalhe();
    expect(within(dialogo).getByText(/Ana às .*\(Corte\)/)).toBeTruthy();
    expect(
      await within(dialogo).findByText(/Cobrança prevista: R\$\s?40,00 \(50% do atendimento\)/),
    ).toBeTruthy();
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.registrar).not.toHaveBeenCalled();
  });

  it("confirmar grava a falta numa chamada só (com o evento) e mostra o valor do banco", async () => {
    mocks.previa.mockResolvedValue({
      ok: true,
      percent: 999,
      amount: 999999,
      precoDoAtendimento: 80,
      jaRegistrada: false,
    });
    const dialogo = await abrirConfirmacaoPeloDetalhe();
    await within(dialogo).findByText(/Cobrança prevista/);
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() => expect(mocks.toastOk).toHaveBeenCalled());
    // a prévia (R$ 999.999,00) não vai ao servidor: só loja, id e status
    expect(mocks.status).toHaveBeenCalledWith({
      data: { shopId: "loja-a", appointmentId: "ag-1", status: "no_show" },
    });
    expect(mocks.toastOk.mock.calls.at(-1)![0]).toMatch(/40,00/);
    expect(mocks.registrar).not.toHaveBeenCalled();
  });

  it("resposta sem o evento: avisa que não marcou e não faz 2ª gravação", async () => {
    mocks.status.mockResolvedValue({ ok: true, idempotentHit: false });
    const dialogo = await abrirConfirmacaoPeloDetalhe();
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() =>
      expect(mocks.toastAviso).toHaveBeenCalledWith(expect.stringMatching(/confira o atendimento/)),
    );
    expect(mocks.registrar).not.toHaveBeenCalled();
  });
});

describe("Agenda: arrastar (mover) pela função do banco", () => {
  it("chama brizu_mover_atendimento com id, profissional e início (sem UPDATE)", async () => {
    mocks.rpc.mockImplementation((nome: string) =>
      Promise.resolve(
        nome === "brizu_mover_atendimento"
          ? { data: { ok: true, idempotente: false }, error: null }
          : { data: [], error: null },
      ),
    );
    const Tela = mocks.componente!;
    render(<Tela />);
    const mover = await screen.findByRole("button", { name: "mover Ana" }, { timeout: 4000 });
    await act(async () => {
      fireEvent.click(mover);
    });
    await waitFor(() => expect(mocks.toastOk).toHaveBeenCalledWith("Agendamento movido"));
    const chamada = mocks.rpc.mock.calls.find(([nome]) => nome === "brizu_mover_atendimento")!;
    expect(chamada[1]).toMatchObject({ _appointment_id: "ag-1", _professional_id: "prof-2" });
    // só o início vai: a duração é decidida no banco; o arraste nunca confirma
    // sozinho nem a agenda do Google (20261124002320) nem o expediente (20261124002370)
    expect(Object.keys(chamada[1] as object).sort()).toEqual([
      "_appointment_id",
      "_confirmar_expediente",
      "_confirmar_google",
      "_confirmar_intervalo",
      "_inicio_visto",
      "_professional_id",
      "_profissional_visto",
      "_starts_at",
    ]);
    expect(chamada[1]).toMatchObject({ _confirmar_expediente: false, _confirmar_google: false });
    // o que a grade mostrava ao soltar: se outra pessoa já mudou, o banco recusa
    expect(chamada[1]).toMatchObject({
      _profissional_visto: "prof-1",
      _inicio_visto: inicio.toISOString(),
    });
    expect(mocks.updates).toBe(0);
  });

  // respostas do mover, uma por chamada, na ordem (o resto do banco responde vazio)
  function moverResponde(...respostas: Array<Record<string, unknown>>) {
    mocks.rpc.mockImplementation((nome: string) =>
      Promise.resolve(
        nome === "brizu_mover_atendimento"
          ? { data: respostas.shift() ?? { ok: true, idempotente: false }, error: null }
          : { data: [], error: null },
      ),
    );
  }
  const chamadasDoMover = () =>
    mocks.rpc.mock.calls
      .filter(([nome]) => nome === "brizu_mover_atendimento")
      .map(([, args]) => args as Record<string, unknown>);

  it("fora do expediente e depois o Google (20261124002370): um aviso de cada vez, o MESMO movimento", async () => {
    moverResponde(
      { ok: false, code: "FORA_DO_EXPEDIENTE" },
      { ok: false, code: "CONFLITO_GOOGLE" },
      { ok: true, idempotente: false },
    );
    const Tela = mocks.componente!;
    render(<Tela />);
    const mover = await screen.findByRole("button", { name: "mover Ana" }, { timeout: 4000 });
    await act(async () => {
      fireEvent.click(mover);
    });
    await screen.findByText(/Esse horário está fora do expediente do estabelecimento\./);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mover mesmo assim" }));
    });
    await screen.findByText(/agenda do Google do profissional/);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mover mesmo assim" }));
    });
    await waitFor(() => expect(mocks.toastOk).toHaveBeenCalledWith("Agendamento movido"));
    const [primeira, segunda, terceira] = chamadasDoMover();
    expect(chamadasDoMover()).toHaveLength(3);
    expect(primeira).toMatchObject({ _confirmar_expediente: false, _confirmar_google: false });
    expect(segunda).toEqual({ ...primeira, _confirmar_expediente: true });
    expect(terceira).toEqual({ ...primeira, _confirmar_expediente: true, _confirmar_google: true });
    expect(mocks.toastErro).not.toHaveBeenCalled();
  });

  it("fora do expediente, Voltar: não move e não avisa erro", async () => {
    moverResponde({ ok: false, code: "FORA_DO_EXPEDIENTE" });
    const Tela = mocks.componente!;
    render(<Tela />);
    const mover = await screen.findByRole("button", { name: "mover Ana" }, { timeout: 4000 });
    await act(async () => {
      fireEvent.click(mover);
    });
    await screen.findByText(/Esse horário está fora do expediente do estabelecimento\./);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(chamadasDoMover()).toHaveLength(1);
    expect(mocks.toastOk).not.toHaveBeenCalled();
    expect(mocks.toastErro).not.toHaveBeenCalled();
  });

  it("horário ocupado: explica o conflito", async () => {
    mocks.rpc.mockImplementation((nome: string) =>
      Promise.resolve(
        nome === "brizu_mover_atendimento"
          ? { data: { ok: false, code: "HORARIO_OCUPADO" }, error: null }
          : { data: [], error: null },
      ),
    );
    const Tela = mocks.componente!;
    render(<Tela />);
    const mover = await screen.findByRole("button", { name: "mover Ana" }, { timeout: 4000 });
    await act(async () => {
      fireEvent.click(mover);
    });
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith("Horário em conflito com outro agendamento."),
    );
  });
});
