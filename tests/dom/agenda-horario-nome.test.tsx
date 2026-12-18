import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TimelineDay } from "@/components/agenda/timeline-day";

// Agenda, visão Dia (PLANO-BRIZU 2.4, conferência na tela em 2026-12-08): os
// botões de horário vazio não tinham nome; o leitor de tela anunciava só
// "botão" em cada quarto de hora de cada profissional.

afterEach(cleanup);

describe("TimelineDay: horários vazios", () => {
  it("cada horário diz a hora e quem atende, e o clique leva os dois", () => {
    const aoClicar = vi.fn();
    render(
      <TimelineDay
        date="2031-11-10"
        professionals={[{ id: "prof-1", name: "Bia" }]}
        appointments={[]}
        blocks={[]}
        startHour={9}
        endHour={10}
        onSlotClick={aoClicar}
      />,
    );
    const horario = screen.getByRole("button", { name: "Novo agendamento às 09:15 com Bia" });
    fireEvent.click(horario);
    expect(aoClicar).toHaveBeenCalledWith("prof-1", "09:15");
    // nenhum botão visível da grade fica sem nome
    const semNome = screen
      .getAllByRole("button")
      .filter((b) => !(b.getAttribute("aria-label") || b.textContent || "").trim());
    expect(semNome).toHaveLength(0);
  });

  it("horário ocupado por agendamento não é anunciado como novo agendamento", () => {
    render(
      <TimelineDay
        date="2031-11-10"
        professionals={[{ id: "prof-1", name: "Bia" }]}
        appointments={[
          {
            id: "ag-1",
            // 09:15 a 09:45 em São Paulo (UTC-3)
            starts_at: "2031-11-10T12:15:00.000Z",
            ends_at: "2031-11-10T12:45:00.000Z",
            status: "confirmed",
            price: 50,
            professional_id: "prof-1",
            professional: { name: "Bia" },
            service: { name: "Corte" },
            client: { name: "Ana", phone: "11999999999" },
          },
        ]}
        blocks={[]}
        startHour={9}
        endHour={10}
        onSlotClick={() => {}}
      />,
    );
    // livres continuam com nome; os quartos de hora sob o agendamento saem
    expect(screen.getByRole("button", { name: "Novo agendamento às 09:00 com Bia" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Novo agendamento às 09:15 com Bia" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Novo agendamento às 09:30 com Bia" })).toBeNull();
    expect(screen.getByRole("button", { name: "Novo agendamento às 09:45 com Bia" })).toBeTruthy();
    // WCAG 1.4.3: a linha do serviço usa a cor da situação sem transparência
    // (com opacity-80 o contraste caía para 3,6:1 no tema claro)
    expect(screen.getByText("Corte").className).not.toMatch(/opacity-/);
  });

  it("sem ação de novo agendamento (só leitura): horários não anunciam ação", () => {
    render(
      <TimelineDay
        date="2031-11-10"
        professionals={[{ id: "prof-1", name: "Bia" }]}
        appointments={[]}
        blocks={[]}
        startHour={9}
        endHour={10}
      />,
    );
    expect(screen.queryByRole("button", { name: /Novo agendamento/ })).toBeNull();
  });

  it("agendamento fora do quarto de hora (09:07): o 09:00 parcialmente coberto também sai", () => {
    const aoClicar = vi.fn();
    render(
      <TimelineDay
        date="2031-11-10"
        professionals={[{ id: "prof-1", name: "Bia" }]}
        appointments={[
          {
            id: "ag-2",
            starts_at: "2031-11-10T12:07:00.000Z",
            ends_at: "2031-11-10T12:20:00.000Z",
            status: "confirmed",
            price: 50,
            professional_id: "prof-1",
            professional: { name: "Bia" },
            service: { name: "Corte" },
            client: { name: "Ana", phone: "11999999999" },
          },
        ]}
        blocks={[]}
        startHour={9}
        endHour={10}
        onSlotClick={aoClicar}
      />,
    );
    expect(screen.queryByRole("button", { name: "Novo agendamento às 09:00 com Bia" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Novo agendamento às 09:15 com Bia" })).toBeNull();
    expect(screen.getByRole("button", { name: "Novo agendamento às 09:30 com Bia" })).toBeTruthy();
    // o clique no fundo ocupado (faixa 09:00–09:07, fora do cartão) não abre novo agendamento
    const fundos = [...document.querySelectorAll<HTMLButtonElement>("button[aria-hidden=true]")];
    expect(fundos).toHaveLength(2);
    for (const f of fundos) fireEvent.click(f);
    expect(aoClicar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Novo agendamento às 09:30 com Bia" }));
    expect(aoClicar).toHaveBeenCalledWith("prof-1", "09:30");
  });
});
