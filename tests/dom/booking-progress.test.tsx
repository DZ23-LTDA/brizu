// @vitest-environment jsdom
// G6, Parte C (c): data e horário são uma tela só. A barra mostra 4 itens e
// "Data e horário" fica ativa nas etapas internas 3 (escolher o dia) e 4.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BookingProgress } from "@/components/booking-wizard/BookingProgress";
import type { Step } from "@/components/booking-wizard/types";

afterEach(cleanup);

function itens(step: Step) {
  render(
    <BookingProgress step={step} service={null} professional={null} date={null} slot={null} />,
  );
  return screen
    .getAllByText(/Serviço|Profissional|Data e horário|Confirmação/, {
      selector: ".min-w-fit",
    })
    .map((el) => el.textContent?.trim());
}

describe("BookingProgress com data e horário juntos", () => {
  it("mostra 4 itens, sem 'Data' e 'Horário' separados", () => {
    expect(itens(1)).toEqual(["Serviço", "Profissional", "Data e horário", "Confirmação"]);
  });

  it("nas etapas 3 e 4 'Data e horário' é a atual, e o que vem antes está feito", () => {
    for (const step of [3, 4] as Step[]) {
      expect(itens(step)).toEqual(["✓ Serviço", "✓ Profissional", "Data e horário", "Confirmação"]);
      cleanup();
    }
  });

  // WCAG 2.1.1: faixa rolável sem nada focável não se percorre pelo teclado; os
  // passos quebram a linha e ficam todos à vista (axe scrollable-region-focusable)
  it("os passos quebram a linha em vez de formar faixa rolável", () => {
    render(<BookingProgress step={1} service={null} professional={null} date={null} slot={null} />);
    const faixa = screen.getByText("Confirmação", { selector: ".min-w-fit" }).parentElement!;
    expect(faixa.className).toContain("flex-wrap");
    expect(faixa.className).not.toContain("overflow-");
  });

  it("o resumo (5) e os dados (6) são o último passo, sem marcá-lo como feito", () => {
    for (const step of [5, 6] as Step[]) {
      expect(itens(step).at(-1)).toBe("Confirmação");
      cleanup();
    }
  });

  it("no resumo, 'Data e horário' fica marcada como feita", () => {
    expect(itens(5)).toEqual(["✓ Serviço", "✓ Profissional", "✓ Data e horário", "Confirmação"]);
  });
});
