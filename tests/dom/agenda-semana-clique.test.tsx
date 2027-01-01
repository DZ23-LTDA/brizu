import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WeekView, type WeekAppt } from "@/components/agenda/week-view";
import { instanteNaLoja, rotuloDia } from "@/lib/shop-clock";

// a Semana só fala com o banco ao arrastar; aqui nada é arrastado
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: vi.fn() } }));

/*
 * F6 (B3 4.3): na Semana, clicar no cartão abre o detalhe e clicar em espaço
 * vazio cria agendamento; cores e nome da situação iguais aos do Dia.
 */
const SEGUNDA = "2026-12-07";
const DOMINGO = "2026-12-06";

function appt(extra: Partial<WeekAppt>): WeekAppt {
  return {
    id: "a1",
    starts_at: instanteNaLoja(SEGUNDA, "10:00", "America/Sao_Paulo").toISOString(),
    ends_at: instanteNaLoja(SEGUNDA, "10:30", "America/Sao_Paulo").toISOString(),
    status: "confirmed",
    checked_in_at: null,
    price: 50,
    professional_id: "p1",
    service: { name: "Corte" },
    client: { name: "Ana" },
    ...extra,
  };
}

afterEach(cleanup);

describe("Agenda, visão Semana", () => {
  it("clicar no cartão abre o detalhe daquele agendamento", () => {
    const onApptClick = vi.fn();
    render(
      <WeekView
        fuso="America/Sao_Paulo"
        appointments={[appt({})]}
        weekStartISO={DOMINGO}
        shopId="s1"
        startHour={8}
        endHour={12}
        onReload={() => {}}
        onApptClick={onApptClick}
        onSlotClick={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Ana, Confirmado.*Corte$/ }));
    expect(onApptClick).toHaveBeenCalledWith("a1");
  });

  it("clicar em espaço vazio pede um agendamento no dia e no horário da célula", () => {
    const onSlotClick = vi.fn();
    render(
      <WeekView
        fuso="America/Sao_Paulo"
        appointments={[]}
        weekStartISO={DOMINGO}
        shopId="s1"
        startHour={8}
        endHour={12}
        onReload={() => {}}
        onSlotClick={onSlotClick}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: `Novo agendamento em ${rotuloDia(SEGUNDA)} às 09:15` }),
    );
    expect(onSlotClick).toHaveBeenCalledWith(SEGUNDA, "09:15");
  });

  it("a situação vai em texto, com as cores do Dia; check-in vira Chegou", () => {
    render(
      <WeekView
        fuso="America/Sao_Paulo"
        appointments={[
          appt({ id: "a1", checked_in_at: "2026-12-07T13:01:00Z" }),
          appt({
            id: "a2",
            status: "canceled",
            starts_at: instanteNaLoja(SEGUNDA, "11:00", "America/Sao_Paulo").toISOString(),
            ends_at: instanteNaLoja(SEGUNDA, "11:30", "America/Sao_Paulo").toISOString(),
            client: { name: "Bia" },
          }),
        ]}
        weekStartISO={DOMINGO}
        shopId="s1"
        startHour={8}
        endHour={12}
        onReload={() => {}}
      />,
    );
    const chegou = screen.getByRole("button", { name: /^Ana, Chegou.*Corte$/ });
    expect(chegou.getAttribute("data-status")).toBe("arrived");
    expect(chegou.className).toContain("bg-status-chegou-bg");
    const cancelado = screen.getByRole("button", { name: /^Bia, Cancelado.*Corte$/ });
    expect(cancelado.className).toContain("line-through");
    expect(cancelado.className).toContain("bg-status-neutro-bg");
  });

  it("o quarto de hora ocupado não abre novo agendamento por cima, nem o cortado no meio", () => {
    render(
      <WeekView
        fuso="America/Sao_Paulo"
        appointments={[
          appt({
            starts_at: instanteNaLoja(SEGUNDA, "09:07", "America/Sao_Paulo").toISOString(),
            ends_at: instanteNaLoja(SEGUNDA, "09:40", "America/Sao_Paulo").toISOString(),
          }),
        ]}
        weekStartISO={DOMINGO}
        shopId="s1"
        startHour={8}
        endHour={12}
        onReload={() => {}}
        onSlotClick={() => {}}
      />,
    );
    const nome = (h: string) => `Novo agendamento em ${rotuloDia(SEGUNDA)} às ${h}`;
    for (const h of ["09:00", "09:15", "09:30"]) {
      expect(screen.queryByRole("button", { name: nome(h) }), h).toBeNull();
    }
    expect(screen.getByRole("button", { name: nome("08:45") })).toBeTruthy();
    expect(screen.getByRole("button", { name: nome("09:45") })).toBeTruthy();
  });

  it("soltar um arraste não abre o detalhe do cartão", () => {
    const onApptClick = vi.fn();
    render(
      <WeekView
        fuso="America/Sao_Paulo"
        appointments={[appt({})]}
        weekStartISO={DOMINGO}
        shopId="s1"
        startHour={8}
        endHour={12}
        onReload={() => {}}
        onApptClick={onApptClick}
      />,
    );
    const cartao = screen.getByRole("button", { name: /^Ana, Confirmado.*Corte$/ });
    // arrasta mais que a distância mínima e solta fora de qualquer célula
    fireEvent.pointerDown(cartao, { clientX: 10, clientY: 10, button: 0, isPrimary: true });
    fireEvent.pointerMove(document, { clientX: 40, clientY: 40 });
    fireEvent.pointerUp(document, { clientX: 40, clientY: 40 });
    // o clique que o navegador dispara depois do arraste é ignorado
    fireEvent.click(cartao);
    expect(onApptClick).not.toHaveBeenCalled();
  });

  it("as células vazias ficam fora do Tab (o teclado usa o Novo agendamento do topo)", () => {
    render(
      <WeekView
        fuso="America/Sao_Paulo"
        appointments={[]}
        weekStartISO={DOMINGO}
        shopId="s1"
        startHour={8}
        endHour={9}
        onReload={() => {}}
        onSlotClick={() => {}}
      />,
    );
    for (const c of screen.getAllByRole("button", { name: /Novo agendamento/ })) {
      expect(c.getAttribute("tabindex")).toBe("-1");
    }
  });

  it("sem quem crie, as células vazias não viram botão", () => {
    render(
      <WeekView
        fuso="America/Sao_Paulo"
        appointments={[]}
        weekStartISO={DOMINGO}
        shopId="s1"
        startHour={8}
        endHour={9}
        onReload={() => {}}
      />,
    );
    expect(screen.queryAllByRole("button", { name: /Novo agendamento/ })).toHaveLength(0);
  });
});
