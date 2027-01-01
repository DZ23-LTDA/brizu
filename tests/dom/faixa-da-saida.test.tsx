/** Aviso a quem está dentro: pediram para entrar sem o aplicativo autenticador (20261124003538). */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ ver: vi.fn(), pedir: vi.fn(), cancelar: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/conta/segundo-fator.functions", () => ({
  minhaSaidaDoFator: m.ver,
  pedirCodigoDaSaida: m.pedir,
  cancelarSaidaDoFator: m.cancelar,
}));
vi.mock("@/components/conta/faixa-do-numero", () => ({ CAIXA: "" }));

import { FaixaDaSaida } from "@/components/conta/faixa-da-saida";

const PEDIDO = { libera_em: "2027-01-04T15:00:00Z", pronta: false, fator_recente: true };
const clicar = async () => {
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Cancelar o pedido" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancelar o pedido" }));
};

beforeEach(() => {
  vi.clearAllMocks();
  m.ver.mockResolvedValue({ serve: true, pedido: PEDIDO });
  m.pedir.mockResolvedValue({ ok: true });
});
afterEach(() => cleanup());

it("sem pedido, ou sem resposta do servidor, não aparece", async () => {
  m.ver.mockResolvedValueOnce({ serve: false, pedido: null });
  const { container } = render(<FaixaDaSaida userId="u" />);
  await waitFor(() => expect(m.ver).toHaveBeenCalledTimes(1));
  expect(container).toBeEmptyDOMElement();
  cleanup();
  m.ver.mockRejectedValueOnce(new Error("fora"));
  const outra = render(<FaixaDaSaida userId="u" />);
  await waitFor(() => expect(m.ver).toHaveBeenCalledTimes(2));
  expect(outra.container).toBeEmptyDOMElement();
});

it("aplicativo antigo: um toque cancela, e a faixa some", async () => {
  m.cancelar.mockResolvedValue({ ok: true });
  render(<FaixaDaSaida userId="u" />);
  await screen.findByRole("alert");
  await clicar();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(m.cancelar).toHaveBeenCalledWith({ data: {} });
  expect(m.pedir).not.toHaveBeenCalled();
});

it("aplicativo recente: manda o código ao e-mail e só cancela com ele", async () => {
  m.cancelar
    .mockResolvedValueOnce({ ok: false, falta_codigo: true, mensagem: "x" })
    .mockResolvedValueOnce({ ok: false, mensagem: "Código errado ou vencido." })
    .mockResolvedValue({ ok: true });
  render(<FaixaDaSaida userId="u" />);
  await screen.findByRole("alert");
  await clicar();
  const campo = await screen.findByLabelText("Código que mandamos ao e-mail da conta");
  expect(m.pedir).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Cancelar o pedido" })).toBeDisabled();
  fireEvent.change(campo, { target: { value: "482913" } });
  await clicar();
  expect(await screen.findByText("Código errado ou vencido.")).toBeInTheDocument();
  await clicar();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(m.cancelar).toHaveBeenLastCalledWith({ data: { codigo: "482913" } });
});
