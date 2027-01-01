import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const confirmar = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => confirmar }));
vi.mock("@/lib/financeiro/consumption.functions", () => ({ confirmarPrecoDoAtendimento: {} }));

import { FixarValorFinal } from "@/components/agenda/fixar-valor-final";

const alvo = { shopId: "loja", appointmentId: "apt", descricao: "Ana às 14:00", anunciado: 80 };
const montar = () => {
  const onFixado = vi.fn();
  render(<FixarValorFinal alvo={alvo} onFechar={vi.fn()} onFixado={onFixado} />);
  return onFixado;
};
const digitar = (texto: string) =>
  fireEvent.change(screen.getByLabelText("Valor final (R$)"), { target: { value: texto } });

beforeEach(() => confirmar.mockReset().mockResolvedValue({ ok: true }));
afterEach(cleanup);

it("grava o valor digitado e pede para concluir", async () => {
  const onFixado = montar();
  digitar("150,00");
  fireEvent.click(screen.getByRole("button", { name: "Gravar e concluir" }));
  await waitFor(() => expect(onFixado).toHaveBeenCalledWith(alvo, true));
  expect(confirmar).toHaveBeenCalledWith({
    data: { shopId: "loja", appointmentId: "apt", preco: 150 },
  });
});

it("só gravar não conclui (para dar o desconto de fidelidade antes)", async () => {
  const onFixado = montar();
  fireEvent.click(screen.getByRole("button", { name: "Só gravar o valor" }));
  await waitFor(() => expect(onFixado).toHaveBeenCalledWith(alvo, false));
});

it("texto que não é valor avisa e não chama o servidor", () => {
  montar();
  digitar("caro");
  fireEvent.click(screen.getByRole("button", { name: "Gravar e concluir" }));
  expect(screen.getByRole("alert").textContent).toMatch(/Digite o valor/);
  expect(confirmar).not.toHaveBeenCalled();
});

it("a recusa do banco aparece na caixa, que continua aberta", async () => {
  confirmar.mockResolvedValue({ ok: false, code: "ABAIXO_DO_ANUNCIADO", preco: 80 });
  const onFixado = montar();
  digitar("50");
  fireEvent.click(screen.getByRole("button", { name: "Gravar e concluir" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/não pode ser menor/);
  expect(onFixado).not.toHaveBeenCalled();
});
