import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lerPagoOnline } from "@/lib/financeiro/pago-online-na-comanda";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("a leitura que nunca volta falha no prazo, e a tela pode oferecer nova tentativa", async () => {
  mocks.rpc.mockReturnValue(new Promise(() => {}));
  const desfecho = vi.fn();
  lerPagoOnline("loja", "comanda").then(
    () => desfecho("leu"),
    () => desfecho("falhou"),
  );
  await vi.advanceTimersByTimeAsync(7_900);
  expect(desfecho).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(desfecho.mock.calls).toEqual([["falhou"]]);
});

it("sem internet, falha na hora e nem chama o banco", async () => {
  mocks.rpc.mockReset();
  vi.stubGlobal("navigator", { onLine: false });
  await expect(lerPagoOnline("loja", "comanda")).rejects.toThrow("sem internet");
  expect(mocks.rpc).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it("a leitura que volta não deixa relógio ligado", async () => {
  mocks.rpc.mockResolvedValue({
    data: [{ pago_cents: 2000, contestado: true, perdida: false }],
    error: null,
  });
  expect(await lerPagoOnline("loja", "comanda")).toEqual({
    centavos: 2000,
    contestado: true,
    perdida: false,
  });
  expect(vi.getTimerCount()).toBe(0);
});
