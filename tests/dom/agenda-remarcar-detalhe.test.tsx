import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Agenda (A1): o detalhe do atendimento tem "Remarcar" para quem pode remarcar (pendente
// ou confirmado), e remarcar fecha o detalhe e relê a grade. O diálogo em si é provado em
// tests/dom/remarcar-atendimento.test.tsx; aqui, a ligação com a tela da Agenda.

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
  status: "confirmed" as string,
  price: 80,
  professional_id: "prof-1",
  professional: { name: "Bia" },
  service: { name: "Corte" },
  client: {
    id: "cli-1",
    name: "Ana",
    phone: "11999999999",
    observacao: null as { texto: string } | null,
  },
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
// a ficha em si é provada em tests/dom/ficha-do-cliente.test.tsx; aqui, a ligação
vi.mock("@/components/admin/ficha-do-cliente-dialog", () => ({
  FichaDoClienteDialog: (p: {
    shopId: string;
    fichaId: string | null;
    onOpenChange: (aberto: boolean) => void;
    onSalva?: () => void;
  }) => (
    <div role="dialog" aria-label="Ficha do cliente">
      {p.shopId}/{p.fichaId}
      <button
        type="button"
        onClick={() => {
          p.onSalva?.();
          p.onOpenChange(false);
        }}
      >
        gravar ficha
      </button>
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
          tabela === "appointments"
            ? [AGENDAMENTO]
            : tabela === "business_hours"
              ? EXPEDIENTE
              : // o que o cliente escreveu ao agendar (003405)
                tabela === "brizu_observacoes_do_cliente"
                ? [{ appointment_id: AGENDAMENTO.id, texto: "prefiro tesoura" }]
                : [],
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

describe("Agenda: Remarcar no detalhe", () => {
  it.each(["pending", "confirmed"])("atendimento %s tem o botão Remarcar", async (status) => {
    AGENDAMENTO.status = status;
    const detalhe = await abrirDetalhe();
    expect(
      within(detalhe).getByRole("button", { name: /Remarcar atendimento de Ana às .*\(Corte\)/ }),
    ).toBeTruthy();
  });

  it.each(["completed", "canceled", "no_show"])(
    "atendimento %s (encerrado) não tem Remarcar",
    async (status) => {
      AGENDAMENTO.status = status;
      const detalhe = await abrirDetalhe();
      expect(within(detalhe).queryByRole("button", { name: /Remarcar atendimento/ })).toBeNull();
    },
  );

  it("remarcar pelo detalhe chama o banco com o profissional do atendimento e fecha o detalhe", async () => {
    AGENDAMENTO.status = "confirmed";
    // 3661: a agenda junta o contato por brizu_contatos_das_fichas (array); mover devolve { ok: true }
    mocks.rpc.mockImplementation((nome: string) =>
      Promise.resolve(
        nome === "brizu_contatos_das_fichas"
          ? { data: [], error: null }
          : { data: { ok: true }, error: null },
      ),
    );
    const detalhe = await abrirDetalhe();
    fireEvent.click(within(detalhe).getByRole("button", { name: /Remarcar atendimento de Ana/ }));
    const remarcar = await screen.findByRole("dialog", { name: "Remarcar atendimento" });
    fireEvent.click(await within(remarcar).findByRole("button", { name: "11:00" }));
    fireEvent.click(within(remarcar).getByRole("button", { name: "Remarcar para 11:00" }));
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith(
        "brizu_mover_atendimento",
        expect.objectContaining({ _appointment_id: "ag-1", _professional_id: "prof-1" }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("Agenda: observação e ficha no detalhe", () => {
  beforeEach(() => {
    AGENDAMENTO.status = "confirmed";
    AGENDAMENTO.client.observacao = null;
  });

  it("mostra a observação da ficha antes de atender", async () => {
    AGENDAMENTO.client.observacao = { texto: "Alergia a esmalte comum" };
    const detalhe = await abrirDetalhe();
    expect(within(detalhe).getByText("Observação da ficha")).toBeTruthy();
    expect(within(detalhe).getByText("Alergia a esmalte comum")).toBeTruthy();
  });

  it("mostra o que o cliente escreveu ao agendar", async () => {
    const detalhe = await abrirDetalhe();
    expect(
      (await within(detalhe).findByText("prefiro tesoura", { exact: false })).textContent,
    ).toBe("Observação do cliente: prefiro tesoura");
  });

  it("sem observação não mostra o bloco, mas a ficha abre do mesmo jeito", async () => {
    const detalhe = await abrirDetalhe();
    expect(within(detalhe).queryByText("Observação da ficha")).toBeNull();
    expect(within(detalhe).getByRole("button", { name: "Abrir ficha de Ana" })).toBeTruthy();
  });

  it("abre a ficha do cliente do atendimento, da loja ativa, e gravar relê a grade", async () => {
    const detalhe = await abrirDetalhe();
    fireEvent.click(within(detalhe).getByRole("button", { name: "Abrir ficha de Ana" }));
    const ficha = await screen.findByRole("dialog", { name: "Ficha do cliente", hidden: true });
    expect(ficha.textContent).toContain("loja-a/cli-1");
    AGENDAMENTO.client.observacao = { texto: "Prefere silêncio" };
    fireEvent.click(within(ficha).getByText("gravar ficha"));
    expect(await screen.findByText("Prefere silêncio")).toBeTruthy();
    expect(screen.queryByText("gravar ficha")).toBeNull();
  });
});
