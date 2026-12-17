// @vitest-environment jsdom
// O número do passo está no cabeçalho da página; aqui fica só o resumo do que já
// foi escolhido, na ordem em que a loja pergunta.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BookingProgress } from "@/components/booking-wizard/BookingProgress";

afterEach(cleanup);

const rotulos = (container: HTMLElement) =>
  [...container.querySelectorAll("span")]
    .map((el) => /^(?:✓ )?([^:]+):/.exec(el.textContent ?? "")?.[1])
    .filter(Boolean);

describe("BookingProgress só com o resumo", () => {
  it("não repete os passos em chips", () => {
    render(<BookingProgress step={3} service={null} professional={null} date={null} slot={null} />);
    for (const passo of ["Data e horário", "Confirmação"]) {
      expect(screen.queryByText(new RegExp(passo))).toBeNull();
    }
  });

  it("segue a ordem da loja: serviço primeiro ou profissional primeiro", () => {
    const normal = render(
      <BookingProgress step={1} service={null} professional={null} date={null} slot={null} />,
    );
    expect(rotulos(normal.container)).toEqual([
      "Serviço",
      "Profissional",
      "Data",
      "Horário",
      "Valor",
    ]);
    cleanup();
    const invertido = render(
      <BookingProgress
        profissionalPrimeiro
        step={1}
        service={null}
        professional={null}
        date={null}
        slot={null}
      />,
    );
    expect(rotulos(invertido.container).slice(0, 2)).toEqual(["Profissional", "Serviço"]);
  });
});
