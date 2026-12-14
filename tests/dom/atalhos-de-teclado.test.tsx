/** Atalhos para quem usa teclado: pular o menu e ir aos agendamentos do dia. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TimelineDay } from "@/components/agenda/timeline-day";
import { ID_DO_CONTEUDO, PularParaConteudo } from "@/components/pular-para-conteudo";

afterEach(cleanup);

describe("pular para o conteúdo", () => {
  it("leva o foco ao conteúdo sem mexer no endereço", () => {
    render(
      <>
        <PularParaConteudo />
        <button type="button">item do menu</button>
        <main id={ID_DO_CONTEUDO} tabIndex={-1}>
          conteúdo
        </main>
      </>,
    );
    const antes = window.location.href;
    fireEvent.click(screen.getByRole("link", { name: "Pular para o conteúdo" }));
    expect(document.activeElement).toBe(screen.getByRole("main"));
    expect(window.location.href).toBe(antes);
  });
});

const ATALHO = "Ir para os agendamentos do dia";
const dia = (appointments: React.ComponentProps<typeof TimelineDay>["appointments"]) => (
  <TimelineDay
    date="2026-12-16"
    professionals={[{ id: "p1", name: "Ana" }]}
    appointments={appointments}
    blocks={[]}
    onSlotClick={() => {}}
  />
);

describe("grade do dia", () => {
  it("o atalho vem antes dos horários e leva ao agendamento", () => {
    render(
      dia([
        {
          id: "a1",
          professional_id: "p1",
          starts_at: "2026-12-16T13:00:00Z",
          ends_at: "2026-12-16T13:30:00Z",
          status: "confirmed",
          price: 50,
          client: { name: "Cliente Um" },
          service: { name: "Corte" },
        } as never,
      ]),
    );
    const botoes = screen.getAllByRole("button");
    const atalho = screen.getByRole("button", { name: ATALHO });
    expect(botoes[0]).toBe(atalho);
    fireEvent.click(atalho);
    expect(document.activeElement?.textContent).toContain("Cliente Um");
  });

  const cartao = (id: string, hora: string, status: string, nome: string) =>
    ({
      id,
      professional_id: "p1",
      starts_at: `2026-12-16T${hora}:00Z`,
      ends_at: `2026-12-16T${hora.slice(0, 2)}:30:00Z`,
      status,
      price: 50,
      client: { name: nome },
    }) as never;

  it("pula o cancelado e, só com cancelados, não há atalho", () => {
    const cancelado = cartao("c1", "12:00", "canceled", "Cliente Cancelado");
    const { rerender } = render(
      dia([cancelado, cartao("c2", "14:00", "confirmed", "Cliente Firme")]),
    );
    fireEvent.click(screen.getByRole("button", { name: ATALHO }));
    expect(document.activeElement?.textContent).toContain("Cliente Firme");
    rerender(dia([cancelado]));
    expect(screen.queryByRole("button", { name: ATALHO })).toBeNull();
  });

  it("sem agendamento não há atalho", () => {
    render(dia([]));
    expect(screen.queryByRole("button", { name: ATALHO })).toBeNull();
  });

  it("agendamento que não aparece na grade não deixa um atalho sem destino", () => {
    render(
      dia([
        {
          id: "a2",
          professional_id: "outro",
          starts_at: "2026-12-16T13:00:00Z",
          ends_at: "2026-12-16T13:30:00Z",
          status: "confirmed",
          price: 50,
        } as never,
      ]),
    );
    expect(screen.queryByRole("button", { name: ATALHO })).toBeNull();
  });
});
