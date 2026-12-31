import { afterEach, describe, expect, it, vi } from "vitest";

import { vibrar } from "@/lib/infra/vibrar";

function ambiente(vibrate: unknown, menosMovimento = false) {
  vi.stubGlobal("window", { matchMedia: () => ({ matches: menosMovimento }) });
  vi.stubGlobal("navigator", vibrate ? { vibrate } : {});
}

describe("vibração nas confirmações", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("um toque curto onde o aparelho suporta", () => {
    const vibrate = vi.fn();
    ambiente(vibrate);
    vibrar();
    expect(vibrate).toHaveBeenCalledWith(20);
  });

  it("nada para quem pede menos movimento", () => {
    const vibrate = vi.fn();
    ambiente(vibrate, true);
    vibrar();
    expect(vibrate).not.toHaveBeenCalled();
  });

  it("sem suporte, ou com o navegador recusando, não quebra", () => {
    ambiente(undefined);
    expect(() => vibrar()).not.toThrow();
    ambiente(() => {
      throw new Error("bloqueado");
    });
    expect(() => vibrar()).not.toThrow();
  });
});
