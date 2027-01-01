import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SeletorDePeriodo, type Periodo } from "@/components/admin/seletor-de-periodo";

/* Seletor de período do Início (F14a): comportamento, não texto do fonte. */
afterEach(cleanup);

function Comigo() {
  const [p, setP] = useState<Periodo>(30);
  return (
    <>
      <SeletorDePeriodo valor={p} onMudar={setP} />
      <output data-testid="escolhido">{p}</output>
    </>
  );
}

const botao = (n: number) => screen.getByRole("button", { name: `${n} dias` });

describe("Seletor de período do Início", () => {
  it("tem 7, 30 e 90 dias num grupo rotulado, com 30 marcado no começo", () => {
    render(<Comigo />);
    expect(screen.getByRole("group", { name: "Período dos indicadores" })).toBeTruthy();
    expect(botao(7).getAttribute("aria-pressed")).toBe("false");
    expect(botao(30).getAttribute("aria-pressed")).toBe("true");
    expect(botao(90).getAttribute("aria-pressed")).toBe("false");
  });

  it("clicar em 7 e depois em 90 troca o período e a marcação", () => {
    render(<Comigo />);
    fireEvent.click(botao(7));
    expect(screen.getByTestId("escolhido").textContent).toBe("7");
    expect(botao(7).getAttribute("aria-pressed")).toBe("true");
    expect(botao(30).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(botao(90));
    expect(screen.getByTestId("escolhido").textContent).toBe("90");
    expect(botao(90).getAttribute("aria-pressed")).toBe("true");
  });
});
