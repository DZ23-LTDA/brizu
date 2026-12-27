/**
 * R61, fatia 4: o painel da equipe mostra quem é atendido e quando quem agendou
 * confirmou que podia agendar para essa pessoa, no fuso da loja. Quem não lê a
 * ficha não vê o nome.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { AtendidoDoHorario } from "@/components/agenda/atendido-do-horario";

describe("quem é atendido no horário", () => {
  afterEach(cleanup);

  it("com a confirmação: o nome e a data e hora no fuso da loja", () => {
    render(
      <AtendidoDoHorario
        nome="Pedro"
        confirmadoEm="2099-01-04T23:30:00Z"
        fichaLegivel
        fuso="America/Sao_Paulo"
      />,
    );
    expect(screen.getByText("Para Pedro, confirmado em 04/01 20:30")).toBeTruthy();
  });

  it("o fuso é o da loja, não o do navegador", () => {
    render(
      <AtendidoDoHorario
        nome="Pedro"
        confirmadoEm="2099-01-04T23:30:00Z"
        fichaLegivel
        fuso="America/Manaus"
      />,
    );
    expect(screen.getByText("Para Pedro, confirmado em 04/01 19:30")).toBeTruthy();
  });

  it("a virada do dia segue o fuso da loja", () => {
    render(
      <AtendidoDoHorario
        nome="Pedro"
        confirmadoEm="2099-03-01T02:05:00Z"
        fichaLegivel
        fuso="America/Sao_Paulo"
      />,
    );
    expect(screen.getByText("Para Pedro, confirmado em 28/02 23:05")).toBeTruthy();
  });

  it("sem a confirmação (marcado pela equipe): só o nome", () => {
    render(<AtendidoDoHorario nome="Pedro" confirmadoEm={null} fichaLegivel fuso="UTC" />);
    expect(screen.getByText("Para Pedro")).toBeTruthy();
    expect(screen.queryByText(/confirmado em/)).toBeNull();
  });

  it("quem não lê a ficha não vê o nome", () => {
    const { container } = render(
      <AtendidoDoHorario
        nome="Pedro"
        confirmadoEm="2099-01-04T23:30:00Z"
        fichaLegivel={false}
        fuso="UTC"
      />,
    );
    expect(container.textContent).toBe("");
  });

  it("horário do próprio dono da ficha: nada", () => {
    const { container } = render(
      <AtendidoDoHorario nome={null} confirmadoEm={null} fichaLegivel fuso="UTC" />,
    );
    expect(container.textContent).toBe("");
  });
});
