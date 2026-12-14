/**
 * Nome de arquivo na tela: encurta no meio, preserva a extensão e nunca passa do limite
 * (em pontos de código, então emoji não corta no meio).
 */
import { describe, expect, it } from "vitest";
import { LIMITE_VISIVEL, nomeEncurtado } from "@/components/admin/atendimento/nome-encurtado";

const contar = (texto: string) => Array.from(texto).length;
const contarGrafemas = (texto: string) =>
  Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(texto)).length;

describe("nomeEncurtado", () => {
  it("nome curto volta inteiro", () => {
    expect(nomeEncurtado("contrato.pdf")).toBe("contrato.pdf");
    const noLimite = "a".repeat(LIMITE_VISIVEL - 4) + ".pdf";
    expect(nomeEncurtado(noLimite)).toBe(noLimite);
  });

  it("nome de 190 caracteres: corta no meio, mantém a extensão e fica no limite", () => {
    const longo = `relatorio-anual-${"x".repeat(170)}.pdf`;
    const curto = nomeEncurtado(longo);
    expect(curto).toMatch(/^relatorio-anual-x+…x+\.pdf$/);
    expect(contar(curto)).toBeLessThanOrEqual(LIMITE_VISIVEL);
  });

  it("limite pequeno: o resultado nunca passa do limite", () => {
    expect(contar(nomeEncurtado("a.bcdefghij", 10))).toBeLessThanOrEqual(10);
    expect(nomeEncurtado("a.bcdefghij", 10)).toBe("a.bcde…hij");
    expect(nomeEncurtado("abcdef", 3)).toBe("abc");
  });

  it("emoji composto (família com ZWJ) conta como uma letra e não é partido", () => {
    const familia = "👨‍👩‍👧‍👦";
    const curto = nomeEncurtado(`${familia.repeat(60)}.pdf`);
    expect(contarGrafemas(curto)).toBeLessThanOrEqual(LIMITE_VISIVEL);
    expect(curto).toMatch(new RegExp(`^(${familia})+…(${familia})+\\.pdf$`, "u"));
  });
});
