import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MonthView } from "@/components/agenda/month-view";

// Grade do mês (PLANO-BRIZU 2.3g): as células eram datas locais do navegador e a
// consulta usava o relógio da loja; agora a grade vem de uma data pura e os
// agendamentos caem no dia da loja.

afterEach(cleanup);

function celulas() {
  return Array.from(document.querySelectorAll(".grid-cols-7")[1].children);
}

describe("MonthView", () => {
  it("monta o mês pela data pura: coluna do dia 1 e quantidade de dias", () => {
    render(
      <MonthView
        fuso="America/Sao_Paulo"
        mesISO="2026-12-01"
        appointments={[]}
        onSelectDay={() => {}}
      />,
    );
    const todas = celulas();
    // 01/12/2026 é terça: duas células vazias antes (domingo e segunda)
    expect(todas[2]).toHaveAccessibleName("Dia 1: sem agendamentos");
    expect(todas[1].tagName).not.toBe("BUTTON");
    expect(screen.getAllByRole("button")).toHaveLength(31);
    expect(todas.length % 7).toBe(0);
  });

  it("fevereiro sem bissexto tem 28 dias", () => {
    render(
      <MonthView
        fuso="America/Sao_Paulo"
        mesISO="2027-02-01"
        appointments={[]}
        onSelectDay={() => {}}
      />,
    );
    expect(screen.getAllByRole("button")).toHaveLength(28);
    // 01/02/2027 é segunda
    expect(celulas()[1]).toHaveAccessibleName("Dia 1: sem agendamentos");
  });

  it("mês que começa no domingo: dia 1 na primeira célula, sem semana em branco", () => {
    render(
      <MonthView
        fuso="America/Sao_Paulo"
        mesISO="2026-02-01"
        appointments={[]}
        onSelectDay={() => {}}
      />,
    );
    expect(celulas()[0]).toHaveAccessibleName("Dia 1: sem agendamentos");
    // 28 dias a partir do domingo: 4 semanas cheias, nenhuma célula vazia
    expect(celulas()).toHaveLength(28);
  });

  it("agendamento da virada do mês cai no dia da loja, e o clique devolve a data pura", () => {
    const escolher = vi.fn();
    render(
      <MonthView
        fuso="America/Sao_Paulo"
        mesISO="2026-12-01"
        appointments={[
          // 31/12 às 22h na loja (São Paulo) = 01/01 01h em UTC
          { starts_at: "2027-01-01T01:00:00.000Z", status: "confirmed" },
          // 01/12 às 00h30 na loja
          { starts_at: "2026-12-01T03:30:00.000Z", status: "no_show" },
        ]}
        onSelectDay={escolher}
      />,
    );
    const dia31 = screen.getByRole("button", { name: /^Dia 31: 1 agendamento/ });
    expect(screen.getByRole("button", { name: /^Dia 1: 1 agendamento.*, 1 falta$/ })).toBeTruthy();
    // o nome é o próprio conteúdo: não há aria-label que possa divergir do que se vê
    expect(dia31).not.toHaveAttribute("aria-label");
    dia31.click();
    expect(escolher).toHaveBeenCalledWith("2026-12-31");
  });

  it("na loja de Manaus, 23:30 do dia 31 fica no dia 31 (em Brasília já é outro mês)", () => {
    render(
      <MonthView
        mesISO="2026-12-01"
        appointments={[{ starts_at: "2027-01-01T03:30:00.000Z", status: "confirmed" }]}
        onSelectDay={() => {}}
        fuso="America/Manaus"
      />,
    );
    expect(screen.getByRole("button", { name: /^Dia 31: 1 agendamento/ })).toBeTruthy();
  });
});
