// @vitest-environment jsdom
// F27-6 fatia 4: ocupado aparece riscado, sem botão e sem motivo.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StepTime } from "@/components/booking-wizard/BookingWizardSteps";

const resposta = vi.fn();
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<object>()),
  useServerFn: () => resposta,
}));
vi.mock("@/lib/availability.functions", () => ({ getPublicAvailability: vi.fn() }));

const hora = (h: string) => `2099-07-04T${h}:00.000Z`;
const montar = () =>
  render(
    <StepTime
      service={{ id: "s", shop_id: "l", duration_minutes: 30 } as never}
      professional={{ id: "p1", name: "Ana" } as never}
      professionals={[]}
      date={new Date("2099-07-04T12:00:00.000Z")}
      onPick={() => {}}
    />,
  );

afterEach(() => {
  cleanup();
  resposta.mockReset();
});

describe("horários ocupados riscados", () => {
  it("aparecem na ordem, riscados e não clicáveis", async () => {
    resposta.mockResolvedValue({
      estado: "com_horarios",
      slots: [{ starts_at: hora("13:00"), ends_at: hora("13:30"), label: "10:00" }],
      ocupados: [{ starts_at: hora("12:00"), professional_id: "p1", label: "09:00" }],
    });
    montar();
    const ocupado = await screen.findByTestId("horario-ocupado");
    expect(ocupado.textContent).toBe("09:00, ocupado");
    expect(ocupado.className).toContain("line-through");
    expect(screen.queryByRole("button", { name: /09:00/ })).toBeNull();
    expect(screen.getByRole("button", { name: "10:00" })).toBeTruthy();
  });

  it("ocupado de outro profissional não entra na grade deste", async () => {
    resposta.mockResolvedValue({
      estado: "com_horarios",
      slots: [{ starts_at: hora("13:00"), ends_at: hora("13:30"), label: "10:00" }],
      ocupados: [{ starts_at: hora("12:00"), professional_id: "p2", label: "09:00" }],
    });
    montar();
    expect(await screen.findByRole("button", { name: "10:00" })).toBeTruthy();
    expect(screen.queryByTestId("horario-ocupado")).toBeNull();
  });

  it("dia todo tomado: avisa e mostra os riscados", async () => {
    resposta.mockResolvedValue({
      estado: "sem_horarios",
      slots: [],
      ocupados: [{ starts_at: hora("12:00"), professional_id: "p1", label: "09:00" }],
    });
    montar();
    expect(await screen.findByTestId("horario-ocupado")).toBeTruthy();
    expect(screen.getByText("Sem horários livres neste dia.")).toBeTruthy();
  });

  it("resposta sem a lista (servidor antigo) continua funcionando", async () => {
    resposta.mockResolvedValue({
      estado: "com_horarios",
      slots: [{ starts_at: hora("13:00"), ends_at: hora("13:30"), label: "10:00" }],
    });
    montar();
    expect(await screen.findByRole("button", { name: "10:00" })).toBeTruthy();
    expect(screen.queryByTestId("horario-ocupado")).toBeNull();
  });
});
