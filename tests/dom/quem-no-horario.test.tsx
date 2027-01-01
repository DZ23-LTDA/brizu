/**
 * R61: no cartão da lista do dia (a grade do celular, 390 px), quem senta na cadeira vem
 * primeiro ("Pedro") e quem agendou fica embaixo ("por Ana Souza"); o leitor de tela ouve
 * os dois no nome do botão.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CartaoDeAtendimento, type AtendimentoDaLista } from "@/components/agenda/lista-do-dia";

const HORARIO: AtendimentoDaLista = {
  id: "ag-1",
  starts_at: "2026-12-27T13:00:00Z",
  ends_at: "2026-12-27T13:30:00Z",
  status: "confirmed",
  price: 40,
  checked_in_at: null,
  professional_id: "pro-1",
  service: { name: "Corte infantil" },
  client: { name: "Ana Souza" },
};

const abrir = (a: AtendimentoDaLista) =>
  render(
    <CartaoDeAtendimento
      a={a}
      mostrarProfissional={false}
      fuso="America/Sao_Paulo"
      onAbrir={vi.fn()}
    />,
  );

describe("cartão da lista do dia com o horário de outra pessoa", () => {
  afterEach(cleanup);
  it("'Pedro' primeiro, 'por Ana Souza' embaixo, e os dois no nome do botão", () => {
    abrir({ ...HORARIO, atendido_nome: "Pedro Henrique" });
    const botao = screen.getByRole("button", { name: /Pedro.*por Ana Souza/ });
    expect(botao).toBeInTheDocument();
    expect(screen.getByText("Pedro")).toBeInTheDocument();
    expect(screen.getByText("por Ana Souza")).toBeInTheDocument();
    expect(botao.textContent).not.toContain("Henrique");
  });

  it("horário da própria ficha: só o nome da ficha", () => {
    abrir(HORARIO);
    expect(screen.getByText("Ana Souza")).toBeInTheDocument();
    expect(screen.queryByText(/^por /)).toBeNull();
  });
});
