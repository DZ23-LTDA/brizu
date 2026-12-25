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
    render(
      <BookingProgress
        fuso="America/Sao_Paulo"
        step={3}
        service={null}
        professional={null}
        date={null}
        slot={null}
      />,
    );
    for (const passo of ["Data e horário", "Confirmação"]) {
      expect(screen.queryByText(new RegExp(passo))).toBeNull();
    }
  });

  it("segue a ordem da loja: serviço primeiro ou profissional primeiro", () => {
    const normal = render(
      <BookingProgress
        fuso="America/Sao_Paulo"
        step={2}
        service={null}
        professional={null}
        date={null}
        slot={null}
      />,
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
        fuso="America/Sao_Paulo"
        profissionalPrimeiro
        step={2}
        service={null}
        professional={null}
        date={null}
        slot={null}
      />,
    );
    expect(rotulos(invertido.container).slice(0, 2)).toEqual(["Profissional", "Serviço"]);
  });

  it("no primeiro passo, sem nada escolhido, o resumo não aparece acima do título", () => {
    const { container } = render(
      <BookingProgress
        fuso="America/Sao_Paulo"
        step={1}
        service={null}
        professional={null}
        date={null}
        slot={null}
      />,
    );
    expect(screen.queryByRole("region", { name: "Resumo do agendamento" })).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("no primeiro passo com algo já escolhido (link com o serviço), o resumo aparece", () => {
    render(
      <BookingProgress
        fuso="America/Sao_Paulo"
        step={1}
        service={{ id: "s1", name: "Corte", price: 40, precoEmTexto: "R$ 40,00" } as never}
        professional={null}
        date={null}
        slot={null}
      />,
    );
    const resumo = screen.getByRole("region", { name: "Resumo do agendamento" });
    expect(resumo.textContent).toContain("Corte");
  });

  it("depois do primeiro passo o resumo aparece mesmo sem escolha guardada", () => {
    render(
      <BookingProgress
        fuso="America/Sao_Paulo"
        step={2}
        service={null}
        professional={null}
        date={null}
        slot={null}
      />,
    );
    expect(screen.getByRole("region", { name: "Resumo do agendamento" })).toBeTruthy();
  });
});
