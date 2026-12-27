import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// O cliente de São Paulo que marca numa loja de Manaus: a hora principal é sempre a da loja, com o nome
// do relógio, e a do aparelho vem embaixo. Quem está no mesmo relógio da loja não vê texto extra.
const m = vi.hoisted(() => ({ rpc: vi.fn(), horarios: vi.fn(), link: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: m.rpc } }));
vi.mock("@/lib/availability.functions", () => ({ getRescheduleAvailability: m.horarios }));
vi.mock("@/lib/link-do-horario", async (original) => ({
  ...(await original<object>()),
  chamarLink: m.link,
}));

import { AppointmentActions } from "@/components/app/appointment-actions";
import { DadosDoAgendamento } from "@/components/app/dados-do-agendamento";
import { ConfirmationScreen } from "@/components/booking-wizard/BookingConfirmation";
import { BookingProgress } from "@/components/booking-wizard/BookingProgress";
import { Remarcar } from "@/components/horario/remarcar";
import { compromissoDaConta } from "@/lib/cliente/compromisso-da-conta";
import type { HorarioDoLink } from "@/lib/link-do-horario";

const MANAUS = "America/Manaus";
const aparelhoEm = (timeZone: string) =>
  vi
    .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
    .mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);

// 23:30 de 30/11 em Manaus; em São Paulo já são 00:30 de 01/12
const TARDE = "2030-12-01T03:30:00.000Z";
// 09:00 em Manaus, 10:00 em São Paulo
const MANHA = "2030-12-02T13:00:00.000Z";

beforeEach(() => {
  m.rpc.mockReset().mockResolvedValue({ data: [], error: null });
  m.horarios.mockReset().mockResolvedValue({
    slots: [{ starts_at: MANHA, ends_at: "2030-12-02T13:30:00.000Z", label: "09:00" }],
  });
  m.link.mockReset().mockResolvedValue({
    situacao: "horarios",
    horarios: [{ inicio: MANHA, rotulo: "09:00" }],
  });
  aparelhoEm("America/Sao_Paulo");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const cartao = (fuso: string | null, inicio = MANHA) => (
  <DadosDoAgendamento inicio={inicio} fuso={fuso} valor="R$ 50,00" />
);

describe("cartão do agendamento", () => {
  it("mostra a hora da loja com o nome do relógio e, embaixo, a do aparelho", () => {
    render(cartao(MANAUS));
    expect(screen.getByText("02/12/2030 às 09:00, horário de Manaus")).toBeTruthy();
    expect(screen.getByText("10:00 no seu aparelho")).toBeTruthy();
  });

  it("quando o dia também muda, o aparelho mostra o dia", () => {
    render(cartao(MANAUS, TARDE));
    expect(screen.getByText("30/11/2030 às 23:30, horário de Manaus")).toBeTruthy();
    expect(screen.getByText("01/12/2030 às 00:30 no seu aparelho")).toBeTruthy();
  });

  it("aparelho no mesmo relógio da loja: nenhum texto extra", () => {
    aparelhoEm("America/Porto_Velho");
    render(cartao(MANAUS));
    expect(screen.getByText("02/12/2030 às 09:00")).toBeTruthy();
    expect(screen.queryByText(/no seu aparelho/)).toBeNull();
  });

  it("sem ler o fuso da loja: vale o relógio do aparelho, e a tela diz isso", () => {
    aparelhoEm("America/Rio_Branco");
    render(cartao(null));
    expect(screen.getByText("02/12/2030 às 08:00, horário do seu aparelho")).toBeTruthy();
  });

  it("o compromisso do calendário leva o fuso e a hora da loja", () => {
    const c = compromissoDaConta(
      {
        id: "a",
        starts_at: TARDE,
        ends_at: "2030-12-01T04:00:00.000Z",
        client_confirmed_at: null,
        status: "confirmed",
        servico: "Corte",
        profissional: null,
        loja: "Loja",
        fuso: MANAUS,
      },
      "",
    );
    expect(c).toMatchObject({ fuso: MANAUS });
    expect(c?.detalhes).toContain("30/11/2030 às 23:30, horário de Manaus");
  });
});

describe("cancelar e remarcar na conta", () => {
  const AG = { id: "ag-1", starts_at: TARDE, status: "confirmed", fuso: MANAUS };

  it("cancelar diz qual horário é, nos dois relógios", async () => {
    render(<AppointmentActions appointment={AG} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByTestId("btn-cancelar"));
    expect(await screen.findByText("30/11/2030 às 23:30, horário de Manaus")).toBeTruthy();
    expect(screen.getByText("01/12/2030 às 00:30 no seu aparelho")).toBeTruthy();
  });

  it("remarcar abre no dia da loja e explica a grade com o primeiro horário", async () => {
    render(<AppointmentActions appointment={AG} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByTestId("btn-remarcar"));
    expect(
      await screen.findByText(
        "horário de Manaus: 09:00 no estabelecimento são 10:00 no seu aparelho.",
      ),
    ).toBeTruthy();
    expect((screen.getByTestId("input-nova-data") as HTMLInputElement).value).toBe("2030-11-30");
    expect(m.horarios).toHaveBeenCalledWith({
      data: { appointmentId: "ag-1", dateISO: "2030-11-30" },
    });
  });
});

describe("remarcar pelo link, sem conta", () => {
  it("abre no dia da loja e confirma nos dois relógios", async () => {
    render(
      <Remarcar
        token="t"
        horario={{ inicio: TARDE, fuso: MANAUS } as HorarioDoLink}
        onPronto={vi.fn()}
        onFechar={vi.fn()}
      />,
    );
    expect((screen.getByLabelText("Nova data") as HTMLInputElement).value).toBe("2030-11-30");
    fireEvent.click(await screen.findByRole("button", { name: "09:00" }));
    expect(await screen.findByText("02/12/2030 às 09:00, horário de Manaus")).toBeTruthy();
    expect(screen.getByText("10:00 no seu aparelho")).toBeTruthy();
  });
});

describe("agendar", () => {
  it("o resumo mostra o horário escolhido nos dois relógios", () => {
    const start = new Date(MANHA);
    render(
      <BookingProgress
        step={6}
        service={null}
        professional={null}
        date={start}
        slot={{ start, end: start, iso: MANHA, label: "09:00" }}
        fuso={MANAUS}
      />,
    );
    expect(screen.getByText("09:00 (10:00 no seu aparelho)")).toBeTruthy();
  });

  it("a tela final mostra os dois; no mesmo relógio, só o da loja", () => {
    const final = (
      <ConfirmationScreen
        shopName="Loja"
        when="02/12/2030 às 09:00"
        serviceName="Corte"
        profName="Ana"
        precoEmTexto="R$ 40,00"
        onNewBooking={vi.fn()}
        agendamento={{ id: "ag-1", inicio: MANHA, fim: "2030-12-02T13:30:00.000Z" }}
        local=""
        fuso={MANAUS}
      />
    );
    const { rerender } = render(final);
    expect(screen.getByText("02/12/2030 às 09:00, horário de Manaus")).toBeTruthy();
    expect(screen.getByText("No seu aparelho")).toBeTruthy();
    aparelhoEm(MANAUS);
    rerender(<></>);
    rerender(final);
    expect(screen.getByText("02/12/2030 às 09:00")).toBeTruthy();
    expect(screen.queryByText("No seu aparelho")).toBeNull();
  });
});
