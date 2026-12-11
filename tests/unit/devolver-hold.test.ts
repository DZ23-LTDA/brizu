import { describe, expect, it, vi } from "vitest";
import { devolverHold } from "@/components/booking-wizard/devolver-hold";

describe("devolverHold", () => {
  it("sucesso na 1ª tentativa: uma chamada, sem espera", async () => {
    const liberar = vi.fn().mockResolvedValue(true);
    const esperar = vi.fn().mockResolvedValue(undefined);
    await expect(devolverHold("h1", liberar, { esperar })).resolves.toBe(true);
    expect(liberar).toHaveBeenCalledTimes(1);
    expect(liberar).toHaveBeenCalledWith("h1");
    expect(esperar).not.toHaveBeenCalled();
  });

  it("falha passageira e depois sucesso: para na tentativa que deu certo", async () => {
    const liberar = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const esperar = vi.fn().mockResolvedValue(undefined);
    await expect(devolverHold("h1", liberar, { esperar })).resolves.toBe(true);
    expect(liberar).toHaveBeenCalledTimes(2);
    expect(esperar).toHaveBeenCalledTimes(1);
    expect(esperar).toHaveBeenCalledWith(1_000);
  });

  it("erro lançado conta como falha e tenta de novo", async () => {
    const liberar = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(true);
    const esperar = vi.fn().mockResolvedValue(undefined);
    await expect(devolverHold("h1", liberar, { esperar })).resolves.toBe(true);
    expect(liberar).toHaveBeenCalledTimes(2);
  });

  it("todas as tentativas falham: devolve false depois de 3 chamadas e 2 esperas", async () => {
    const liberar = vi.fn().mockResolvedValue(false);
    const esperar = vi.fn().mockResolvedValue(undefined);
    await expect(devolverHold("h1", liberar, { esperar })).resolves.toBe(false);
    expect(liberar).toHaveBeenCalledTimes(3);
    expect(esperar.mock.calls).toEqual([[1_000], [2_000]]);
  });

  it("tentativas 0 ainda tenta uma vez", async () => {
    const liberar = vi.fn().mockResolvedValue(true);
    await expect(devolverHold("h1", liberar, { tentativas: 0 })).resolves.toBe(true);
    expect(liberar).toHaveBeenCalledTimes(1);
  });

  it("tentativas NaN ou Infinity: usa o padrão finito (3)", async () => {
    const esperar = vi.fn().mockResolvedValue(undefined);
    for (const tentativas of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const liberar = vi.fn().mockResolvedValue(false);
      await expect(devolverHold("h1", liberar, { tentativas, esperar })).resolves.toBe(false);
      expect(liberar).toHaveBeenCalledTimes(3);
    }
  });

  it("espera que falha não interrompe: devolve false sem lançar", async () => {
    const liberar = vi.fn().mockResolvedValue(false);
    const esperar = vi.fn().mockRejectedValue(new Error("timer"));
    await expect(devolverHold("h1", liberar, { esperar })).resolves.toBe(false);
    expect(liberar).toHaveBeenCalledTimes(3);
  });

  it("resposta que não é true (undefined) não conta como sucesso", async () => {
    const liberar = vi.fn().mockResolvedValue(undefined as unknown as boolean);
    const esperar = vi.fn().mockResolvedValue(undefined);
    await expect(devolverHold("h1", liberar, { esperar })).resolves.toBe(false);
    expect(liberar).toHaveBeenCalledTimes(3);
  });
});
