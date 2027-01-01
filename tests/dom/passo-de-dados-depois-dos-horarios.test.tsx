import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adiantarPassoDeDadosQuandoOcioso,
  esquecerPassoDeDados,
  PRAZO_DO_OCIOSO_MS,
} from "@/components/booking-wizard/carregar-passo-de-dados";

/**
 * Dimensão 5, F4: o formulário de dados (com a validação e o CSS que o import
 * dinâmico arrasta) só desce depois dos horários, num momento ocioso.
 */
describe("adiantar a etapa de dados depois dos horários", () => {
  const original = window.requestIdleCallback;
  beforeEach(() => esquecerPassoDeDados());
  afterEach(() => {
    window.requestIdleCallback = original;
    vi.useRealTimers();
  });

  it("espera o momento ocioso, com prazo, e não pede na hora", () => {
    const ociosos: Array<{ fn: () => void; timeout?: number }> = [];
    window.requestIdleCallback = ((fn: () => void, op?: { timeout?: number }) => {
      ociosos.push({ fn, timeout: op?.timeout });
      return 1;
    }) as typeof window.requestIdleCallback;
    const carregar = vi.fn(() => Promise.resolve({ StepClientInfo: () => null }));
    adiantarPassoDeDadosQuandoOcioso(carregar as never);
    expect(carregar).not.toHaveBeenCalled();
    expect(ociosos).toHaveLength(1);
    expect(ociosos[0]!.timeout).toBe(PRAZO_DO_OCIOSO_MS);
    ociosos[0]!.fn();
    expect(carregar).toHaveBeenCalledTimes(1);
  });

  it("sem requestIdleCallback (Safari): pede depois de um prazo, nunca na hora", () => {
    vi.useFakeTimers();
    // @ts-expect-error simula o navegador sem a API
    window.requestIdleCallback = undefined;
    const carregar = vi.fn(() => Promise.resolve({ StepClientInfo: () => null }));
    adiantarPassoDeDadosQuandoOcioso(carregar as never);
    expect(carregar).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(carregar).toHaveBeenCalledTimes(1);
  });

  it("chamado de novo (outro dia, outra pessoa) não baixa duas vezes", async () => {
    window.requestIdleCallback = ((fn: () => void) => {
      fn();
      return 1;
    }) as typeof window.requestIdleCallback;
    const carregar = vi.fn(() => Promise.resolve({ StepClientInfo: () => null }));
    adiantarPassoDeDadosQuandoOcioso(carregar as never);
    adiantarPassoDeDadosQuandoOcioso(carregar as never);
    expect(carregar).toHaveBeenCalledTimes(1);
  });

  it("falha de rede no adiantamento não estoura: a etapa tenta de novo ao abrir", async () => {
    window.requestIdleCallback = ((fn: () => void) => {
      fn();
      return 1;
    }) as typeof window.requestIdleCallback;
    const carregar = vi
      .fn()
      .mockRejectedValueOnce(new Error("rede"))
      .mockResolvedValue({ StepClientInfo: () => null });
    adiantarPassoDeDadosQuandoOcioso(carregar as never);
    await Promise.resolve();
    await Promise.resolve();
    adiantarPassoDeDadosQuandoOcioso(carregar as never);
    expect(carregar).toHaveBeenCalledTimes(2);
  });
});
