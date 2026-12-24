import { describe, expect, it } from "vitest";

import {
  estadoDoAcesso,
  LIMITE_DE_REENVIO_MS,
  normalizarEmailDoConvite,
  revogarRemoveMembro,
  segundosParaReenviar,
} from "@/lib/loja/acesso-do-profissional";

describe("estadoDoAcesso", () => {
  it("sem conta ligada: sem acesso", () => {
    expect(estadoDoAcesso({ userId: null, membroDesde: null, ultimoLoginEm: null })).toBe(
      "sem-acesso",
    );
  });
  it("ligada mas ainda sem login depois de virar membro: convite enviado", () => {
    expect(
      estadoDoAcesso({ userId: "u", membroDesde: "2026-12-10T10:00:00Z", ultimoLoginEm: null }),
    ).toBe("convite-enviado");
  });
  it("conta que já existia (login ANTERIOR ao vínculo) não aparece como 'com acesso': não revela quem tem conta", () => {
    expect(
      estadoDoAcesso({
        userId: "u",
        membroDesde: "2026-12-10T10:00:00Z",
        ultimoLoginEm: "2026-11-01T10:00:00Z",
      }),
    ).toBe("convite-enviado");
  });
  it("login depois de virar membro: com acesso", () => {
    expect(
      estadoDoAcesso({
        userId: "u",
        membroDesde: "2026-12-10T10:00:00Z",
        ultimoLoginEm: "2026-12-11T09:00:00Z",
      }),
    ).toBe("com-acesso");
  });
});

describe("limite de reenvio", () => {
  it("nunca enviou: pode; logo depois: espera; passado o limite: pode", () => {
    expect(segundosParaReenviar(undefined, 1_000)).toBe(0);
    expect(segundosParaReenviar(1_000, 1_000 + 10_000)).toBe(50);
    expect(segundosParaReenviar(1_000, 1_000 + LIMITE_DE_REENVIO_MS)).toBe(0);
  });
});

describe("revogarRemoveMembro", () => {
  it("só remove quem era apenas profissional e sem outra ficha usando a conta", () => {
    expect(revogarRemoveMembro({ papel: "professional", outrosProfissionaisDaConta: 0 })).toBe(
      true,
    );
    expect(revogarRemoveMembro({ papel: "professional", outrosProfissionaisDaConta: 1 })).toBe(
      false,
    );
    expect(revogarRemoveMembro({ papel: "admin", outrosProfissionaisDaConta: 0 })).toBe(false);
    expect(revogarRemoveMembro({ papel: "reception", outrosProfissionaisDaConta: 0 })).toBe(false);
    expect(revogarRemoveMembro({ papel: null, outrosProfissionaisDaConta: 0 })).toBe(false);
  });
});

describe("normalizarEmailDoConvite", () => {
  it("aceita e normaliza; recusa o que não parece e-mail", () => {
    expect(normalizarEmailDoConvite("  Ana@Loja.COM ")).toBe("ana@loja.com");
    expect(normalizarEmailDoConvite("sem-arroba")).toBeNull();
    expect(normalizarEmailDoConvite("a b@c.com")).toBeNull();
    expect(normalizarEmailDoConvite("")).toBeNull();
  });
});

describe("mensagens do servidor de acesso", () => {
  it("toda mensagem lançada pelo servidor (fora forbidden e rate_limited) está na lista que a tela mostra como está", async () => {
    const { readFileSync } = await import("node:fs");
    const { MENSAGENS_DO_ACESSO } = await import("@/lib/loja/acesso-do-profissional");
    const fonte = readFileSync("src/lib/loja/acesso-do-profissional.functions.ts", "utf8");
    const lancadas = [...fonte.matchAll(/throw new Error\("([^"]+)"\)/g)].map((m) => m[1]!);
    const faltando = lancadas.filter(
      (t) => !t.startsWith("forbidden") && !MENSAGENS_DO_ACESSO.includes(t),
    );
    expect(faltando).toEqual([]);
    expect(lancadas.length).toBeGreaterThan(5);
  });
});
