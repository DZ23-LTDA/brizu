import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { CartaoDeAtendimento } from "@/components/agenda/lista-do-dia";

afterEach(cleanup);

function desenhar(notes: string | null) {
  render(
    <CartaoDeAtendimento
      a={{
        id: "ag-1",
        starts_at: "2026-12-07T12:00:00Z",
        ends_at: "2026-12-07T13:00:00Z",
        status: "confirmed",
        price: 50,
        professional_id: "p1",
        service: { name: "Massagem" },
        client: { name: "Ana", notes },
      }}
      mostrarProfissional={false}
      onAbrir={vi.fn()}
    />,
  );
  return screen.getByRole("button", { name: /Ana/ });
}

it("no celular, o cartão avisa que há observação e não mostra o texto dela", () => {
  const cartao = desenhar("Alergia a esmalte");
  expect(cartao.textContent).toContain("Tem observação na ficha");
  expect(cartao.textContent).not.toContain("Alergia");
});

it.each([null, "", "  "])("sem observação (%o) não há sinal", (notes) => {
  expect(desenhar(notes).textContent).not.toContain("Tem observação na ficha");
});
