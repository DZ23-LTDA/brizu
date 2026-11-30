import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StepDate } from "@/components/booking-wizard/BookingWizardSteps";

describe("Agendamento: etapa de data", () => {
  it("dias em que a loja não abre aparecem desabilitados e não são escolhidos", () => {
    const onPick = vi.fn();
    const hoje = new Date().getDay();
    render(<StepDate date={null} onPick={onPick} diasFechados={[hoje]} />);

    const fechados = screen.getAllByRole("button", { name: /fechado/i });
    expect(fechados.length).toBeGreaterThanOrEqual(2); // 14 dias = ao menos 2 iguais
    fechados.forEach((b) => expect(b).toBeDisabled());
    fireEvent.click(fechados[0]);
    expect(onPick).not.toHaveBeenCalled();

    const abertos = screen.getAllByRole("button").filter((b) => !(b as HTMLButtonElement).disabled);
    expect(abertos).toHaveLength(14 - fechados.length);
    fireEvent.click(abertos[0]);
    expect(onPick).toHaveBeenCalledOnce();
  });

  it("sem lista de dias fechados, todos os 14 dias ficam disponíveis", () => {
    render(<StepDate date={null} onPick={() => {}} />);
    expect(screen.getAllByRole("button").every((b) => !(b as HTMLButtonElement).disabled)).toBe(
      true,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("dias fechados não confirmados: todos os dias aparecem, com aviso", () => {
    render(<StepDate date={null} onPick={() => {}} diasFechadosIncertos />);
    expect(screen.getByRole("status").textContent).toMatch(
      /não conseguimos confirmar os dias em que a empresa fecha/i,
    );
    expect(screen.getAllByRole("button").every((b) => !(b as HTMLButtonElement).disabled)).toBe(
      true,
    );
  });
});
