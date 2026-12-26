import { describe, it, expect } from "vitest";
import { parseAppBarberText } from "@/lib/loja/appbarber-parse";

/**
 * Smoke do project "unit" — valida que:
 *  1. Vitest carrega TS + alias @/.
 *  2. Uma função pura real do projeto roda no Node sem dependências.
 */
describe("smoke:unit", () => {
  it("parseAppBarberText extrai nome e UF de uma linha BR válida", () => {
    const raw =
      "5.0Barbearia ZiguiRua Vereador Vitório Cassiano , 86 - 12403600 Loteamento Residencial Carangola - Pindamonhangaba/SP";
    const parsed = parseAppBarberText(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.rating).toBe(5);
    expect(parsed?.name).toBe("Barbearia Zigui");
    expect(parsed?.state).toBe("SP");
    expect(parsed?.isBrazil).toBe(true);
  });

  it("parseAppBarberText retorna null para entrada vazia", () => {
    expect(parseAppBarberText("")).toBeNull();
    expect(parseAppBarberText(null)).toBeNull();
  });
});
