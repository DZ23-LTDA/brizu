import { describe, expect, it } from "vitest";

import { codigoTotp, msAteTrocar } from "../e2e/support/totp";

/* Vetores do RFC 6238 (segredo "12345678901234567890", SHA-1), em 6 dígitos. */
const SEGREDO = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("código TOTP do e2e da plataforma", () => {
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("em %i s o código é %s", (segundos, esperado) => {
    expect(codigoTotp(SEGREDO, segundos * 1000)).toBe(esperado);
  });

  it("recusa segredo que não é base32", () => {
    expect(() => codigoTotp("não é base32!")).toThrow();
  });

  it("conta quanto falta para o código trocar", () => {
    expect(msAteTrocar(30_000 * 5 + 1_000)).toBe(29_000);
  });
});
