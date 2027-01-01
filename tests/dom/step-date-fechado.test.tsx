import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StepDate } from "@/components/booking-wizard/BookingWizardSteps";
import { hojeNoFuso } from "@/lib/comum/datetime";

describe("Agendamento: etapa de data", () => {
  it("dias em que a loja não abre aparecem desabilitados e não são escolhidos", () => {
    const onPick = vi.fn();
    // o primeiro dia oferecido é o HOJE da loja (São Paulo), não o do navegador
    const hoje = hojeNoFuso("America/Sao_Paulo").getDay();
    render(<StepDate tz="America/Sao_Paulo" date={null} onPick={onPick} diasFechados={[hoje]} />);

    const fechados = screen.getAllByRole("button", { name: /fechado/i });
    expect(fechados.length).toBeGreaterThanOrEqual(2); // 14 dias = ao menos 2 iguais
    fechados.forEach((b) => expect(b).toBeDisabled());
    // o nome começa pelo que se vê ("qua 5 fechado", WCAG 2.5.3) e segue com a data por extenso
    const [semana, numero, aviso] = Array.from(fechados[0].children, (c) => c.textContent);
    expect(fechados[0]).toHaveAccessibleName(
      new RegExp(`^${semana} ${numero} ${aviso}, ${numero} de [a-zç]+$`),
    );
    fireEvent.click(fechados[0]);
    expect(onPick).not.toHaveBeenCalled();

    const abertos = screen.getAllByRole("button").filter((b) => !(b as HTMLButtonElement).disabled);
    expect(abertos).toHaveLength(14 - fechados.length);
    fireEvent.click(abertos[0]);
    expect(onPick).toHaveBeenCalledOnce();
  });

  it("sem lista de dias fechados, todos os 14 dias ficam disponíveis", () => {
    render(<StepDate tz="America/Sao_Paulo" date={null} onPick={() => {}} />);
    expect(screen.getAllByRole("button").every((b) => !(b as HTMLButtonElement).disabled)).toBe(
      true,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("dias fechados não confirmados: todos os dias aparecem, com aviso", () => {
    render(<StepDate tz="America/Sao_Paulo" date={null} onPick={() => {}} diasFechadosIncertos />);
    expect(screen.getByRole("status").textContent).toMatch(
      /não conseguimos confirmar os dias em que a empresa fecha/i,
    );
    expect(screen.getAllByRole("button").every((b) => !(b as HTMLButtonElement).disabled)).toBe(
      true,
    );
  });

  it("com o assistente aberto, a lista avança na virada da meia-noite da loja (TEC-15)", () => {
    vi.useFakeTimers();
    try {
      // 23:59 de 08/12 em São Paulo (02:59 UTC de 09/12)
      vi.setSystemTime(new Date("2026-12-09T02:59:00.000Z"));
      render(<StepDate date={null} onPick={() => {}} tz="America/Sao_Paulo" />);
      const primeiro = () => screen.getAllByRole("button")[0]!.textContent ?? "";
      expect(primeiro()).toMatch(/8/);
      act(() => {
        vi.setSystemTime(new Date("2026-12-09T03:01:00.000Z")); // 00:01 de 09/12
        vi.advanceTimersByTime(60_000);
      });
      expect(primeiro()).toMatch(/9/);
      expect(primeiro()).not.toMatch(/8/);
    } finally {
      vi.useRealTimers();
    }
  });
});
