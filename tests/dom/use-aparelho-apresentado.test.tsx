import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** 3497: a primeira tela só lê depois de o banco saber que aparelho é este. */
const m = vi.hoisted(() => ({ apresentar: vi.fn(), sessao: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: m.sessao } },
}));
vi.mock("@/lib/conta/reconhecer-aparelho", () => ({ reconhecerAparelho: m.apresentar }));
const { useAparelhoApresentado } = await import("@/hooks/use-aparelho-apresentado");

function Tela({ conta }: { conta?: string }) {
  return <p>{useAparelhoApresentado(conta) ? "pronta" : "espera"}</p>;
}
beforeEach(() => {
  m.sessao.mockResolvedValue({ data: { session: { access_token: "t" } } });
  m.apresentar.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("espera o aparelho se apresentar, e recomeça em outra conta", async () => {
  let terminar = () => {};
  m.apresentar.mockImplementation(() => new Promise<void>((r) => (terminar = r)));
  const { rerender } = render(<Tela conta="u1" />);
  await vi.waitFor(() => expect(m.apresentar).toHaveBeenCalled());
  expect(screen.getByText("espera")).toBeTruthy();
  terminar();
  expect(await screen.findByText("pronta")).toBeTruthy();
  rerender(<Tela conta="u2" />);
  expect(screen.getByText("espera")).toBeTruthy();
});

it("sem conta, não libera; banco sem resposta não prende a pessoa", async () => {
  vi.useFakeTimers();
  m.apresentar.mockImplementation(() => new Promise<void>(() => {}));
  const { rerender } = render(<Tela />);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByText("espera")).toBeTruthy();
  rerender(<Tela conta="u1" />);
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByText("pronta")).toBeTruthy();
});

it("falha ao ler a sessão também libera", async () => {
  m.sessao.mockRejectedValue(new Error("x"));
  render(<Tela conta="u1" />);
  expect(await screen.findByText("pronta")).toBeTruthy();
});
