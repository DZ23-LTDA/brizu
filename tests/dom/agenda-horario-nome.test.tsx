import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TimelineDay } from "@/components/agenda/timeline-day";

// Agenda, visão Dia (PLANO-BRIZU 2.4): cada célula da grade tem nome completo e independente da navegação de
// tabela: quem, quando e a situação ("Bia, 09:15, livre" / "Bia, 09:15, ocupado: Ana (Corte)"). Antes do
// teclado em grade (roving tabindex), eram botões "Novo agendamento às 09:15 com Bia" e os ocupados saíam.

afterEach(cleanup);

const AGENDAMENTO = (o: Record<string, unknown> = {}) => ({
  id: "ag-1",
  // 09:15 a 09:45 em São Paulo (UTC-3)
  starts_at: "2031-11-10T12:15:00.000Z",
  ends_at: "2031-11-10T12:45:00.000Z",
  status: "confirmed" as const,
  price: 50,
  professional_id: "prof-1",
  professional: { name: "Bia" },
  service: { name: "Corte" },
  client: { name: "Ana", phone: "11999999999" },
  ...o,
});

describe("TimelineDay: células da grade", () => {
  it("cada horário diz quem atende, a hora e a situação, e o clique leva os dois", () => {
    const aoClicar = vi.fn();
    render(
      <TimelineDay
        fuso="America/Sao_Paulo"
        date="2031-11-10"
        professionals={[{ id: "prof-1", name: "Bia" }]}
        appointments={[]}
        blocks={[]}
        startHour={9}
        endHour={10}
        onSlotClick={aoClicar}
      />,
    );
    fireEvent.click(screen.getByRole("gridcell", { name: "Bia, 09:15, livre" }));
    expect(aoClicar).toHaveBeenCalledWith("prof-1", "09:15");
    // nenhuma célula da grade fica sem nome
    const semNome = screen
      .getAllByRole("gridcell")
      .filter((b) => !(b.getAttribute("aria-label") || "").trim());
    expect(semNome).toHaveLength(0);
  });

  it("horário ocupado continua na grade, com o nome de quem ocupa, e leva ao atendimento", () => {
    const aoClicarSlot = vi.fn();
    const aoClicarAtendimento = vi.fn();
    render(
      <TimelineDay
        fuso="America/Sao_Paulo"
        date="2031-11-10"
        professionals={[{ id: "prof-1", name: "Bia" }]}
        appointments={[AGENDAMENTO()]}
        blocks={[]}
        startHour={9}
        endHour={10}
        onSlotClick={aoClicarSlot}
        onApptClick={aoClicarAtendimento}
      />,
    );
    expect(screen.getByRole("gridcell", { name: "Bia, 09:00, livre" })).toBeTruthy();
    expect(screen.getByRole("gridcell", { name: "Bia, 09:45, livre" })).toBeTruthy();
    const ocupada = screen.getByRole("gridcell", { name: "Bia, 09:15, ocupado: Ana (Corte)" });
    expect(screen.getByRole("gridcell", { name: "Bia, 09:30, ocupado: Ana (Corte)" })).toBeTruthy();
    fireEvent.click(ocupada);
    expect(aoClicarAtendimento).toHaveBeenCalledWith("ag-1");
    expect(aoClicarSlot).not.toHaveBeenCalled();
    // WCAG 1.4.3: a linha do serviço usa a cor da situação sem transparência
    expect(screen.getByText("Corte").className).not.toMatch(/opacity-/);
  });

  it("cancelado não ocupa o horário: a célula volta a ser livre", () => {
    render(
      <TimelineDay
        fuso="America/Sao_Paulo"
        date="2031-11-10"
        professionals={[{ id: "prof-1", name: "Bia" }]}
        appointments={[AGENDAMENTO({ status: "canceled" })]}
        blocks={[]}
        startHour={9}
        endHour={10}
        onSlotClick={() => {}}
      />,
    );
    expect(screen.getByRole("gridcell", { name: "Bia, 09:15, livre" })).toBeTruthy();
  });

  it("sem ação de novo agendamento (só leitura): não há grade nem células anunciadas", () => {
    render(
      <TimelineDay
        fuso="America/Sao_Paulo"
        date="2031-11-10"
        professionals={[{ id: "prof-1", name: "Bia" }]}
        appointments={[]}
        blocks={[]}
        startHour={9}
        endHour={10}
      />,
    );
    expect(screen.queryByRole("grid")).toBeNull();
    expect(screen.queryByRole("gridcell")).toBeNull();
    expect(screen.queryByRole("button", { name: /Pular a grade/ })).toBeNull();
    // os fundos seguem fora do teclado e do leitor de tela
    for (const f of document.querySelectorAll<HTMLButtonElement>("button[data-celula]")) {
      expect(f.getAttribute("aria-hidden")).toBe("true");
      expect(f.tabIndex).toBe(-1);
    }
  });

  it("agendamento fora do quarto de hora (09:07): o 09:00 parcialmente coberto também é ocupado", () => {
    const aoClicarSlot = vi.fn();
    render(
      <TimelineDay
        fuso="America/Sao_Paulo"
        date="2031-11-10"
        professionals={[{ id: "prof-1", name: "Bia" }]}
        appointments={[
          AGENDAMENTO({
            id: "ag-2",
            starts_at: "2031-11-10T12:07:00.000Z",
            ends_at: "2031-11-10T12:20:00.000Z",
          }),
        ]}
        blocks={[]}
        startHour={9}
        endHour={10}
        onSlotClick={aoClicarSlot}
      />,
    );
    expect(screen.getByRole("gridcell", { name: "Bia, 09:00, ocupado: Ana (Corte)" })).toBeTruthy();
    expect(screen.getByRole("gridcell", { name: "Bia, 09:15, ocupado: Ana (Corte)" })).toBeTruthy();
    expect(screen.getByRole("gridcell", { name: "Bia, 09:30, livre" })).toBeTruthy();
    // clicar numa célula ocupada nunca abre um novo agendamento por cima
    fireEvent.click(screen.getByRole("gridcell", { name: "Bia, 09:00, ocupado: Ana (Corte)" }));
    expect(aoClicarSlot).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("gridcell", { name: "Bia, 09:30, livre" }));
    expect(aoClicarSlot).toHaveBeenCalledWith("prof-1", "09:30");
  });
});
