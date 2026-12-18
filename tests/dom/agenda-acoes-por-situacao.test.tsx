import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Agenda: as ações de cada situação vêm de uma regra só (emAberto): Concluir e Marcar falta
// só em atendimento em aberto. Faltou, Cancelado e Concluído não concluem (mexeria em receita,
// comissão e fidelidade); o banco também recusa (tests/sql/concluir-atendimento-encerrado.sql).

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  loja: { id: "loja-a", name: "Loja A" },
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
  status: "confirmed" as string,
  price: 80,
  professional_id: "prof-1",
  check_in_token: null,
  professional: { name: "Bia" },
  service: { name: "Corte" },
  client: { id: "cli-1", name: "Ana", phone: "11999999999" },
};

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => ({}) };
  },
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: mocks.loja.id, loading: false }),
}));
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

describe("Agenda: Concluir e Marcar falta só em atendimento em aberto", () => {
  it.each(["pending", "confirmed"])(
    "detalhe de %s tem Concluir, Marcar falta e Cancelar",
    async (status) => {
      AGENDAMENTO.status = status;
      const detalhe = await abrirDetalhe();
      expect(within(detalhe).getByRole("button", { name: "Concluir" })).toBeTruthy();
      expect(within(detalhe).getByRole("button", { name: "Marcar falta" })).toBeTruthy();
      expect(within(detalhe).getByRole("button", { name: "Cancelar" })).toBeTruthy();
    },
  );

  it.each(["no_show", "canceled", "completed"])(
    "detalhe de %s não tem Concluir, Marcar falta nem Cancelar",
    async (status) => {
      AGENDAMENTO.status = status;
      const detalhe = await abrirDetalhe();
      expect(within(detalhe).queryByRole("button", { name: "Concluir" })).toBeNull();
      expect(within(detalhe).queryByRole("button", { name: "Marcar falta" })).toBeNull();
      expect(within(detalhe).queryByRole("button", { name: "Cancelar" })).toBeNull();
    },
  );

  it.each([
    ["no_show", "Faltou"],
    ["canceled", "Cancelado"],
    ["completed", "Concluído"],
  ])("Por situação: o cartão em %s (%s) não tem Concluir", async (status) => {
    AGENDAMENTO.status = status;
    const cartao = await abrirQuadro();
    expect(within(cartao).queryByRole("button", { name: "Concluir" })).toBeNull();
  });

  it.each(["pending", "confirmed"])("Por situação: o cartão em %s tem Concluir", async (status) => {
    AGENDAMENTO.status = status;
    const cartao = await abrirQuadro();
    expect(within(cartao).getByRole("button", { name: "Concluir" })).toBeTruthy();
  });

  it("Chegou (check-in feito, ainda confirmado): o cartão fica em Chegou e conclui", async () => {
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
});
