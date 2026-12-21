/**
 * O hash e o gerador dos tokens de convite ficam num módulo só (src/lib/seguranca/hash-de-token.ts);
 * valores fixos do SHA-256 (RFC 6234) provam que a extração não mudou o hash que já está gravado no
 * banco, e nenhum outro arquivo do servidor guarda uma cópia.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { sha256Hex, tokenAleatorioHex } from "@/lib/seguranca/hash-de-token";

describe("hash dos tokens de convite", () => {
  it("SHA-256 em hexadecimal, com valores conhecidos", async () => {
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(await sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(await sha256Hex("convite-é-ñ")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("o token aleatório tem 2 caracteres por byte e não repete", () => {
    expect(tokenAleatorioHex()).toMatch(/^[0-9a-f]{48}$/);
    expect(tokenAleatorioHex(32)).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenAleatorioHex()).not.toBe(tokenAleatorioHex());
  });

  it("nenhum arquivo do servidor guarda cópia própria do hash", () => {
    for (const arquivo of [
      "src/lib/loja/marketplace-import.functions.ts",
      "src/lib/loja/shop-claim.functions.ts",
      "src/lib/plataforma/pre-registration.server.ts",
    ]) {
      const fonte = readFileSync(arquivo, "utf8");
      expect(fonte, arquivo).toContain('from "@/lib/seguranca/hash-de-token"');
      expect(fonte, arquivo).not.toMatch(/function sha256Hex/);
      expect(fonte, arquivo).not.toMatch(/subtle\.digest/);
    }
  });
});
