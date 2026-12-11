import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A etapa de horário usa o pedido adiantado, e consulta se ele falhou. */
const consultar = vi.fn();
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: () => consultar,
}));

const { StepTime } = await import("@/components/booking-wizard/BookingWizardSteps");
const { criarHorariosAdiantados } = await import("@/components/booking-wizard/horarios-adiantados");

const service = { id: "s1", shop_id: "loja", duration_minutes: 30, name: "Corte" };
const profissional = { id: "p1", name: "Ana" };
const date = new Date(2026, 11, 11, 12);
const PEDIDO = {
  shopId: "loja",
  dateISO: "2026-12-11",
  professionalId: "p1",
  serviceId: "s1",
  durationMinutes: 30,
};
const resposta = (label: string) => ({
  slots: [{ starts_at: "2026-12-11T13:00:00Z", ends_at: "2026-12-11T13:30:00Z", label }],
});

function abrir(adiantados: ReturnType<typeof criarHorariosAdiantados>) {
  render(
    <StepTime
      service={service as never}
      professional={profissional as never}
      professionals={[profissional as never]}
      date={date}
      onPick={() => {}}
      adiantados={adiantados as never}
    />,
  );
}

describe("etapa de horário com pedido adiantado", () => {
  beforeEach(() => {
    consultar.mockReset();
    consultar.mockResolvedValue(resposta("11:00"));
  });
  afterEach(cleanup);

  it("mostra os horários adiantados sem consultar de novo", async () => {
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => resposta("10:00"));
    abrir(adiantados);
    expect(await screen.findByText("10:00")).toBeTruthy();
    expect(consultar).not.toHaveBeenCalled();
  });

  it("pedido adiantado VAZIO por falha passageira: consulta de novo e mostra o horário (caso do dono)", async () => {
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => ({ slots: [], notes: [] }));
    abrir(adiantados);
    expect(await screen.findByText("11:00")).toBeTruthy();
    expect(screen.queryByText(/sem horários livres/i)).toBeNull();
    expect(consultar).toHaveBeenCalledTimes(1);
  });

  it("vazio de verdade (sem horário na consulta nova): a mensagem certa, depois de consultar", async () => {
    consultar.mockResolvedValue({ slots: [], notes: ["fully_booked"] });
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => ({ slots: [], notes: [] }));
    abrir(adiantados);
    expect(await screen.findByText(/sem horários livres/i)).toBeTruthy();
    expect(consultar).toHaveBeenCalledTimes(1);
  });

  it("pedido adiantado com erro de dependência no servidor: consulta e mostra", async () => {
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => ({
      slots: [],
      notes: ["availability_dependency_error"],
    }));
    abrir(adiantados);
    expect(await screen.findByText("11:00")).toBeTruthy();
    expect(consultar).toHaveBeenCalledTimes(1);
  });

  it("a consulta de recuperação também com erro de dependência: falha com nova tentativa, nunca 'sem horários'", async () => {
    consultar.mockResolvedValue({ slots: [], notes: ["availability_dependency_error"] });
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => ({ slots: [], notes: [] }));
    abrir(adiantados);
    expect(await screen.findByRole("button", { name: /tentar novamente/i })).toBeTruthy();
    expect(screen.queryByText(/sem horários livres/i)).toBeNull();
  });

  it("pedido adiantado que falhou: consulta e mostra", async () => {
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => {
      throw new Error("fora do ar");
    });
    abrir(adiantados);
    expect(await screen.findByText("11:00")).toBeTruthy();
    expect(consultar).toHaveBeenCalledWith({ data: PEDIDO });
  });
});
