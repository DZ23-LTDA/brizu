import { expect, it, vi } from "vitest";

/** No navegador, montar e usar um esquema não tenta `new Function`: a CSP o barraria (R64). */
it("o zod valida sem tentar gerar código", async () => {
  vi.resetModules();
  const tentativa = vi.fn();
  const Original = globalThis.Function;
  vi.stubGlobal(
    "Function",
    new Proxy(Original, {
      construct(alvo, args) {
        tentativa(args);
        return Reflect.construct(alvo, args) as object;
      },
    }),
  );
  try {
    await import("@/lib/infra/zod-sem-eval");
    const { z } = await import("zod");
    expect(z.object({ nome: z.string() }).parse({ nome: "Ana" })).toEqual({ nome: "Ana" });
    expect(z.object({ nome: z.string() }).safeParse({ nome: 1 }).success).toBe(false);
    expect(tentativa).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
