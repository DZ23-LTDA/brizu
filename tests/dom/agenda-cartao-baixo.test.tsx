import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TimelineDay } from "@/components/agenda/timeline-day";

// Cartão da visão Dia: 24 px por 15 min. Três linhas não cabem em 30 min, e o que
// ficava cortado era a situação e o valor.
afterEach(cleanup);

const desenhar = (minutos: number, notes: string | null = null) => {
  const inicio = new Date("2031-11-10T12:00:00.000Z");
  render(
    <TimelineDay
      fuso="America/Sao_Paulo"
      date="2031-11-10"
      professionals={[{ id: "prof-1", name: "Bia" }]}
      appointments={[
        {
          id: "ag-1",
          starts_at: inicio.toISOString(),
          ends_at: new Date(inicio.getTime() + minutos * 60_000).toISOString(),
          status: "confirmed",
          price: 50,
          professional_id: "prof-1",
          professional: { name: "Bia" },
          service: { name: "Corte longo" },
          client: {
            name: "Ana",
            phone: "11999999999",
            observacao: notes === null ? null : { texto: notes },
          },
        },
      ]}
      blocks={[]}
      startHour={9}
      endHour={12}
    />,
  );
  const escondido = (texto: RegExp | string) =>
    Boolean(screen.getByText(texto).closest(".sr-only"));
  return {
    servico: escondido("Corte longo"),
    situacao: escondido("Confirmado"),
    valor: escondido(/R\$\s*50,00/),
    nome: screen.getByRole("button", { name: /Ana/ }),
  };
};

describe("cartão do atendimento conforme a altura", () => {
  it.each([
    [60, { servico: false, situacao: false, valor: false }],
    [45, { servico: false, situacao: false, valor: false }],
    [30, { servico: true, situacao: false, valor: false }],
    [15, { servico: true, situacao: true, valor: true }],
  ])("%i min", (minutos, escondidos) => {
    const tela = desenhar(minutos);
    expect({ servico: tela.servico, situacao: tela.situacao, valor: tela.valor }).toEqual(
      escondidos,
    );
    // o leitor de tela recebe tudo em qualquer tamanho
    expect(tela.nome.textContent).toContain("Corte longo");
    expect(tela.nome.textContent).toContain("Confirmado");
  });
});

it("sinal de observação na ficha no cartão do dia, sem o texto dela", () => {
  const { nome } = desenhar(15, "Alergia a esmalte");
  expect(nome.querySelector('[data-selo="observacao"]')).not.toBeNull();
  expect(nome.textContent).toContain("Tem observação na ficha");
  expect(nome.textContent).not.toContain("Alergia");
});
