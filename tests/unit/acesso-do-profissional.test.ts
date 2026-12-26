import { describe, expect, it } from "vitest";

import {
  estadoDoAcesso,
  LIMITE_DE_REENVIO_MS,
  normalizarEmailDoConvite,
  segundosParaReenviar,
} from "@/lib/loja/acesso-do-profissional";

describe("estadoDoAcesso", () => {
  const agora = Date.parse("2026-12-25T12:00:00Z");
  it.each([
    ["sem-acesso", null, null],
    ["convite-enviado", null, "2026-12-26T00:00:00Z"],
    ["convite-vencido", null, "2026-12-25T12:00:00Z"],
    ["com-acesso", "u", null],
  ] as const)("%s", (estado, userId, conviteExpiraEm) => {
    expect(estadoDoAcesso({ userId, conviteExpiraEm }, agora)).toBe(estado);
  });
});

describe("limite de reenvio", () => {
  it("nunca enviou: pode; logo depois: espera; passado o limite: pode", () => {
    expect(segundosParaReenviar(undefined, 1_000)).toBe(0);
    expect(segundosParaReenviar(1_000, 1_000 + 10_000)).toBe(50);
    expect(segundosParaReenviar(1_000, 1_000 + LIMITE_DE_REENVIO_MS)).toBe(0);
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
