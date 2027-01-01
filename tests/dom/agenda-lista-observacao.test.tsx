import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { CartaoDeAtendimento } from "@/components/agenda/lista-do-dia";

afterEach(cleanup);

function desenhar(observacao: { texto: string } | null) {
  render(
    <CartaoDeAtendimento
      fuso="America/Sao_Paulo"
      a={{
        id: "ag-1",
        starts_at: "2026-12-07T12:00:00Z",
        ends_at: "2026-12-07T13:00:00Z",
        status: "confirmed",
        price: 50,
        professional_id: "p1",
        service: { name: "Massagem" },
        client: { name: "Ana", observacao },
      }}
      mostrarProfissional={false}
      onAbrir={vi.fn()}
    />,
  );
  return screen.getByRole("button", { name: /Ana/ });
}

it("no celular, o cartão avisa que há observação e não mostra o texto dela", () => {
  const cartao = desenhar({ texto: "Alergia a esmalte" });
  expect(cartao.textContent).toContain("Tem observação na ficha");
  expect(cartao.textContent).not.toContain("Alergia");
});

it("sem observação não há sinal", () => {
  expect(desenhar(null).textContent).not.toContain("Tem observação na ficha");
});
