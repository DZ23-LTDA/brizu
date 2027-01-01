/** Depois do segundo fator, na entrada: a conta em recuperação que ficou sem ele só segue com a senha nova (20261124003577). */
import { act, cleanup, render } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  falta: vi.fn(),
  ir: vi.fn(),
  pronto: undefined as (() => void) | undefined,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes, useSearch: () => ({}) }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/conta/segundo-fator.functions", () => ({ faltaSenhaNova: m.falta }));
vi.mock("@/lib/conta/segundo-fator-na-entrada", () => ({
  destinoDepoisDoSegundoFator: () => "/destino",
}));
vi.mock("@/components/auth/entrada-com-segundo-fator", () => ({
  EntradaComSegundoFator: ({ onPronto }: { onPronto: () => void }) => {
    m.pronto = onPronto;
    return null;
  },
}));

import { Route } from "@/routes/auth/segundo-fator";
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("location", { ...window.location, replace: m.ir });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ["falta a senha nova", () => m.falta.mockResolvedValue(true), "/reset-password?nova=1"],
  [
    "sem resposta do servidor",
    () => m.falta.mockRejectedValue(new Error("x")),
    "/reset-password?nova=1",
  ],
  ["nada falta", () => m.falta.mockResolvedValue(false), "/destino"],
])("%s", async (_n, preparar, destino) => {
  preparar();
  render(<Pagina />);
  await act(async () => m.pronto?.());
  expect(m.ir.mock.calls).toEqual([[destino]]);
});
