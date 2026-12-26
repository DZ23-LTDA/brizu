import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { LegendaDaAgenda } from "@/components/agenda/legenda-da-agenda";

// A legenda da Agenda é uma CHAVE de leitura da grade, não uma seção: sem título em negrito
// (não entra na lista de títulos da página ao lado de "Horários disponíveis"), com os seis
// estados que a grade desenha, e anunciada como grupo "Legenda".

afterEach(cleanup);

describe("Legenda da Agenda", () => {
  it("é um grupo nomeado com os seis estados, sem virar título da página", () => {
    render(<LegendaDaAgenda />);
    const grupo = screen.getByRole("group", { name: "Legenda" });
    for (const estado of [
      "Aguardando",
      "Confirmado",
      "Chegou",
      "Finalizado",
      "Cancelado",
      "Faltou",
    ]) {
      expect(within(grupo).getByText(estado)).toBeTruthy();
    }
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("o rótulo visível é de apoio (pequeno, cor de apoio) e não é lido duas vezes", () => {
    render(<LegendaDaAgenda />);
    const rotulo = screen.getByText("Legenda");
    expect(rotulo.getAttribute("aria-hidden")).toBe("true");
    expect(rotulo.className).toContain("text-muted-foreground");
    expect(rotulo.className).not.toContain("font-semibold");
  });
});
