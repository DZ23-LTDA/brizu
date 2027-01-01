// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// A busca do profissional, só entre quem ele já atendeu: uma leitura por abertura, e o texto filtra nela.
const ler = vi.hoisted(() => vi.fn());
vi.mock("@/lib/clientes/clientes-atendidos", async (original) => ({
  ...(await original<typeof import("@/lib/clientes/clientes-atendidos")>()),
  clientesAtendidos: ler,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

const { useBuscaDeClientes } = await import("@/hooks/use-busca-de-clientes");

type Props = { aberto: boolean; releitura: number; quem: string };
const montar = () =>
  renderHook((p: Props) => useBuscaDeClientes(p.aberto, "loja-a", p.releitura, p.quem), {
    initialProps: { aberto: true, releitura: 0, quem: "pro-a" },
  });
const passar = () => act(async () => vi.advanceTimersByTimeAsync(2_000));

beforeEach(() => {
  vi.useFakeTimers();
  ler.mockReset().mockResolvedValue([
    { id: "1", name: "Ana", phone: null },
    { id: "2", name: "Bia", phone: null },
  ]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("digitar filtra na mesma leitura", async () => {
  const { result } = montar();
  await passar();
  expect(result.current.clientes.map((c) => c.name)).toEqual(["Ana", "Bia"]);
  act(() => result.current.setTermo("bi"));
  await passar();
  expect(result.current.clientes.map((c) => c.name)).toEqual(["Bia"]);
  expect(ler).toHaveBeenCalledTimes(1);
});

it("abrir de novo, tentar de novo e trocar de profissional leem de novo, uma vez cada", async () => {
  const { rerender } = montar();
  await passar();
  rerender({ aberto: false, releitura: 0, quem: "pro-a" });
  await passar();
  expect(ler).toHaveBeenCalledTimes(1);
  rerender({ aberto: true, releitura: 0, quem: "pro-a" });
  await passar();
  expect(ler).toHaveBeenCalledTimes(2);
  rerender({ aberto: true, releitura: 1, quem: "pro-a" });
  await passar();
  expect(ler).toHaveBeenCalledTimes(3);
  rerender({ aberto: true, releitura: 1, quem: "pro-b" });
  await passar();
  expect(ler.mock.calls.map(([quem]) => quem)).toEqual(["pro-a", "pro-a", "pro-a", "pro-b"]);
});

it("a leitura que falha vira erro, e tentar de novo o apaga", async () => {
  ler.mockRejectedValueOnce(new Error("caiu"));
  const { result, rerender } = montar();
  await passar();
  expect(result.current.erro).toBe(true);
  rerender({ aberto: true, releitura: 1, quem: "pro-a" });
  await passar();
  expect(result.current.erro).toBe(false);
  expect(result.current.clientes).toHaveLength(2);
});

it("trocar de profissional: a lista e o erro do anterior somem na hora", async () => {
  const { result, rerender } = montar();
  await passar();
  expect(result.current.clientes).toHaveLength(2);
  ler.mockReturnValueOnce(new Promise(() => {}));
  rerender({ aberto: true, releitura: 0, quem: "pro-b" });
  expect(result.current.clientes).toEqual([]);
  await passar();
  expect(result.current.clientes).toEqual([]);
});
