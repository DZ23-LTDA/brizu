import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * PARIDADE ENTRE REPOSITÓRIOS.
 *
 * `src/data/stripe-catalog.ts` precisa ser byte-idêntico em dz23barber e
 * dz23-beleza: os dois sites vendem o mesmo SaaS com os mesmos price_id.
 *
 * Se este teste falhar, o catálogo foi alterado em um repositório só.
 * A correção é replicar a mudança no outro repositório e atualizar este hash
 * NOS DOIS — nunca apagar o teste.
 */
const CANONICAL_SHA256 = "4c9976dff8dd3f4e3e6ef73886680bdd4baef6c6db01746f3922cc0093d828fc";

describe("stripe-catalog — paridade entre DZ23 Barber e DZ23 Beleza", () => {
  it("mantém o catálogo byte-idêntico ao repositório irmão", () => {
    const path = fileURLToPath(new URL("../../src/data/stripe-catalog.ts", import.meta.url));
    const sha = createHash("sha256").update(readFileSync(path)).digest("hex");
    expect(sha).toBe(CANONICAL_SHA256);
  });
});
