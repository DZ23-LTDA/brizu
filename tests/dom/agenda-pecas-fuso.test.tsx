/**
 * As peças do Dia da Agenda no fuso da LOJA (F2.1 do fuso por estabelecimento). Loja de Manaus:
 * 23:30 de 24/12 lá já é 00:30 de 25/12 em Brasília. Dia e hora seguem o relógio da loja, em
 * qualquer fuso do aparelho.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  lista: vi.fn(),
  faltas: vi.fn(),
  disponibilidade: () => Promise.resolve({ slots: [], notes: [] }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => mocks.rpc(nome, args),
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "gt", "order"]) q[m] = () => q;
      q.limit = () =>
        Promise.resolve({
          data: [
            {
              id: "e1",
              window_start: "2026-12-25T03:30:00.000Z",
              notes: null,
              client: { name: "Ana" },
            },
          ],
          error: null,
        });
      return q;
    },
  },
}));
vi.mock("@/lib/availability.functions", () => ({
  getPublicAvailability: mocks.disponibilidade,
  getRescheduleAvailability: (a: unknown) => mocks.lista(a),
  listarProfissionaisParaTroca: () => Promise.resolve({ profissionais: [] }),
}));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve({}),
}));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({
  JANELA_FALTAS_SEM_REGISTRO_DIAS: 60,
  faltasSemRegistro: (a: unknown) => mocks.faltas(a),
  recordNoShow: vi.fn(),
}));

const { AgendaSidePanel } = await import("@/components/agenda/agenda-side-panel");
const { FaltasSemRegistro } = await import("@/components/agenda/faltas-sem-registro");
const { HistoricoSobDemanda } = await import("@/components/agenda/historico-sob-demanda");
const { CanceladoPeloCliente, RemarcadoPeloCliente } =
  await import("@/components/agenda/presenca-do-cliente");
const { RemarcarAtendimento } = await import("@/components/agenda/remarcar-atendimento");
const { TimelineDay } = await import("@/components/agenda/timeline-day");

const MANAUS = "America/Manaus";
const TARDE = "2026-12-25T03:30:00.000Z"; // 23:30 de 24/12 em Manaus

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T03:45:00.000Z") });
  mocks.rpc.mockReset().mockResolvedValue({ data: [], error: null });
  mocks.lista.mockReset().mockResolvedValue({ slots: [], notes: [] });
  mocks.faltas.mockReset().mockResolvedValue({
    ok: true,
    faltas: [{ id: "f1", starts_at: TARDE, cliente: "Ana" }],
    truncado: false,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("peças da Agenda numa loja de Manaus", () => {
  it("a grade do Dia põe o cartão, o almoço, o bloqueio e o agora na hora de lá", () => {
    render(
      <TimelineDay
        fuso={MANAUS}
        date="2026-12-24"
        startHour={9}
        endHour={24}
        professionals={[{ id: "p1", name: "Bia" }]}
        appointments={[
          {
            id: "a1",
            starts_at: "2026-12-24T14:00:00.000Z",
            ends_at: "2026-12-24T15:00:00.000Z",
            status: "confirmed",
            price: 50,
            professional_id: "p1",
            professional: { name: "Bia" },
            service: { name: "Corte" },
            client: { name: "Ana", phone: "11999999999" },
          },
        ]}
        blocks={[
          {
            id: "b1",
            professional_id: "p1",
            starts_at: "2026-12-24T20:00:00.000Z",
            ends_at: "2026-12-24T21:00:00.000Z",
            title: "Curso",
          },
        ]}
        intervalo={{ inicio: "12:00", fim: "13:00" }}
        onSlotClick={() => {}}
      />,
    );
    const topo = (el: HTMLElement) => parseFloat(el.style.top);
    expect(topo(screen.getByTestId("agenda-appt"))).toBe(96); // 10:00
    expect(parseFloat(screen.getByTestId("agenda-appt").style.height)).toBe(96);
    expect(topo(screen.getByTestId("agenda-intervalo"))).toBe(3 * 96); // 12:00
    const bloqueio = screen.getByText(/Bloqueado: Curso/).closest("div") as HTMLElement;
    expect(topo(bloqueio)).toBe(7 * 96); // 16:00
    expect(topo(screen.getAllByTestId("agenda-agora")[0])).toBe(14.75 * 96); // 23:45
    // a célula das 10:00 está ocupada por Ana; a das 11:00, livre
    expect(screen.getByRole("gridcell", { name: "Bia, 11:00, livre" })).toBeTruthy();
    expect(screen.queryByRole("gridcell", { name: "Bia, 10:00, livre" })).toBeNull();
  });

  it("Remarcar abre no dia do atendimento em Manaus, mostra a hora de lá e aceita o hoje de lá", async () => {
    render(
      <RemarcarAtendimento
        fuso={MANAUS}
        appointmentId="ag-1"
        profissionalId="p1"
        inicio={TARDE}
        descricao="Ana"
        onRemarcado={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remarcar atendimento de Ana" }));
    const dialogo = await screen.findByRole("dialog", { name: "Remarcar atendimento" });
    expect(mocks.lista).toHaveBeenCalledWith({
      data: { appointmentId: "ag-1", dateISO: "2026-12-24" },
    });
    expect(within(dialogo).getByText(/Hoje: 24\/12\/2026 às 23:30/)).toBeTruthy();
    const data = dialogo.querySelector('input[type="date"]') as HTMLInputElement;
    expect(data.value).toBe("2026-12-24");
    expect(data.min).toBe("2026-12-24");
  });

  it("o histórico, a falta sem registro e o recado do cliente trazem o dia e a hora de Manaus", async () => {
    mocks.rpc.mockResolvedValue({
      data: [
        {
          criado_em: TARDE,
          evento: "status",
          de: "confirmed",
          para: "no_show",
          quem: "Rui",
          origem: "equipe",
          motivo: null,
        },
      ],
      error: null,
    });
    render(
      <>
        <HistoricoSobDemanda fuso={MANAUS} appointmentId="ag-1" descricao="Ana" />
        <FaltasSemRegistro fuso={MANAUS} shopId="loja-a" />
        <CanceladoPeloCliente fuso={MANAUS} status="canceled" motivo="cliente_link" em={TARDE} />
        <RemarcadoPeloCliente fuso={MANAUS} status="confirmed" em={TARDE} por={null} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ver histórico de Ana" }));
    // hoje em Manaus (24/12): só a hora
    expect(await screen.findByText("Falta marcada por Rui, 23:30")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Ver faltas" }));
    expect(screen.getByRole("button", { name: /Ana em 24\/12\/2026 às 23:30/ })).toBeTruthy();
    expect(screen.getByText("Cancelado pelo cliente (link), 24/12/2026 às 23:30")).toBeTruthy();
    expect(screen.getByText("Remarcado pelo cliente, 24/12/2026 às 23:30")).toBeTruthy();
  });

  it("a preferência na lista de espera é o dia de Manaus", async () => {
    render(
      <AgendaSidePanel
        fuso={MANAUS}
        shopId="loja-a"
        date="2026-12-24"
        setDate={() => {}}
        appointments={[]}
      />,
    );
    expect(await screen.findByText("Preferência: 24/12/2026")).toBeTruthy();
  });
});
