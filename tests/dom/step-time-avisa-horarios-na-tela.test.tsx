import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Dimensão 5, F4: a etapa de horário avisa quando a consulta do dia terminou,
 * para o formulário de dados descer só depois (sem disputar a banda com ela).
 */
const consultar = vi.fn();
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: () => consultar,
}));

const { StepTime } = await import("@/components/booking-wizard/BookingWizardSteps");

const service = { id: "s1", shop_id: "loja", duration_minutes: 30, name: "Corte" };
const profissional = { id: "p1", name: "Ana" };
const date = new Date(2026, 11, 11, 12);
const comHorario = {
  slots: [{ starts_at: "2026-12-11T13:00:00Z", ends_at: "2026-12-11T13:30:00Z", label: "10:00" }],
  notes: [] as string[],
  estado: "com_horarios" as const,
};

function abrir(onHorariosNaTela: () => void) {
  render(
    <StepTime
      tz="America/Sao_Paulo"
      service={service as never}
      professional={profissional as never}
      professionals={[profissional as never]}
      date={date}
      onPick={() => {}}
      onHorariosNaTela={onHorariosNaTela}
    />,
  );
}

describe("etapa de horário avisa quando os horários chegaram", () => {
  beforeEach(() => consultar.mockReset());
  afterEach(cleanup);

  it("não avisa enquanto a consulta está no ar; avisa uma vez quando ela responde", async () => {
    let responder!: (r: typeof comHorario) => void;
    consultar.mockReturnValue(new Promise((r) => (responder = r)));
    const aviso = vi.fn();
    abrir(aviso);
    await waitFor(() => expect(consultar).toHaveBeenCalledTimes(1));
    expect(aviso).not.toHaveBeenCalled();
    responder(comHorario);
    expect(await screen.findByText("10:00")).toBeTruthy();
    expect(aviso).toHaveBeenCalledTimes(1);
  });

  it("consulta que falhou também libera a banda: avisa", async () => {
    // só a primeira falha; o que vier depois (outra tentativa) responde vazio
    consultar
      .mockRejectedValueOnce(new Error("rede"))
      .mockResolvedValue({ slots: [], notes: ["fully_booked"], estado: "sem_horarios" });
    const aviso = vi.fn();
    abrir(aviso);
    expect(await screen.findByRole("button", { name: /tentar novamente/i })).toBeTruthy();
    expect(aviso).toHaveBeenCalledTimes(1);
  });
});
