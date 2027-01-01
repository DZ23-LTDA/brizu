import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WeekView } from "@/components/agenda/week-view";
import { instanteNaLoja } from "@/lib/shop-clock";

// Semana: 14 px por 15 min. O cartão mostra só o que cabe inteiro; o resto fica no
// nome do botão (leitor de tela) e no detalhe.
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
afterEach(cleanup);

const desenhar = (minutos: number, notes: string | null = null) => {
  const inicio = instanteNaLoja("2026-12-07", "09:00", "America/Sao_Paulo");
  render(
    <WeekView
      fuso="America/Sao_Paulo"
      appointments={[
        {
          id: "a1",
          starts_at: inicio.toISOString(),
          ends_at: new Date(inicio.getTime() + minutos * 60_000).toISOString(),
          status: "confirmed",
          checked_in_at: null,
          price: 50,
          professional_id: "p1",
          service: { name: "Corte longo" },
          client: { name: "Ana", observacao: notes === null ? null : { texto: notes } },
        },
      ]}
      weekStartISO="2026-12-06"
      shopId="s1"
      startHour={8}
      endHour={12}
      onReload={() => {}}
    />,
  );
  return screen.getByRole("button", { name: /^Ana,.*Confirmado/ });
};

/** O texto que aparece: sem o que é só para o leitor de tela. */
const visivel = (botao: HTMLElement) => {
  const copia = botao.cloneNode(true) as HTMLElement;
  copia.querySelectorAll(".sr-only").forEach((n) => n.remove());
  // blocos e itens flex não têm espaço entre si no DOM: junta os textos na ordem da tela
  const passo = document.createTreeWalker(copia, NodeFilter.SHOW_TEXT);
  const textos: string[] = [];
  while (passo.nextNode()) textos.push(passo.currentNode.textContent!.trim());
  return textos.filter(Boolean).join(" ");
};

describe("cartão da semana conforme a altura", () => {
  it.each<[number, string]>([
    [15, "Ana · Confirmado"],
    [30, "Ana · Confirmado"],
    [45, "Ana Confirmado · R$ 50,00"],
    [60, "Ana Confirmado · R$ 50,00"],
    [75, "Ana Corte longo Confirmado · R$ 50,00"],
  ])("%i min", (minutos, esperado) => {
    const botao = desenhar(minutos);
    expect(visivel(botao).replace(/\u00a0/g, " ")).toBe(esperado);
    // o nome sai do conteúdo: aria-label esconderia o que se vê (WCAG 2.5.3)
    expect(botao.getAttribute("aria-label")).toBeNull();
    // o serviço e o valor continuam no nome; escondido, o serviço fica no fim
    for (const parte of ["Corte longo", "50,00"]) expect(botao.textContent).toContain(parte);
    if (minutos < 75) expect(botao.textContent).toMatch(/Corte longo$/);
  });
});

it("sinal de observação na ficha: aparece até no cartão baixo, sem o texto dela", () => {
  const botao = desenhar(15, "Alergia a esmalte");
  expect(botao.querySelector('[data-selo="observacao"]')).not.toBeNull();
  expect(botao.textContent).toContain("Tem observação na ficha");
  expect(botao.textContent).not.toContain("Alergia");
  cleanup();
  expect(desenhar(15).querySelector('[data-selo="observacao"]')).toBeNull();
});
