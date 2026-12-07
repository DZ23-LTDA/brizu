import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { termoDeBuscaSeguro } from "@/lib/busca-segura";

/* AppSec item 11: termo de busca no filtro textual do PostgREST. */
describe("termoDeBuscaSeguro", () => {
  it("mantém nomes com acento, números de telefone e espaços", () => {
    expect(termoDeBuscaSeguro("  Salão  da Ana  ")).toBe("Salão da Ana");
    expect(termoDeBuscaSeguro("+55 11 91234-5678")).toBe("+55 11 91234-5678");
    expect(termoDeBuscaSeguro("Studio D'Ávila")).toBe("Studio D'Ávila");
  });

  it("remove tudo o que muda a sintaxe do filtro", () => {
    expect(termoDeBuscaSeguro("a,status.eq.x")).toBe("astatuseqx");
    expect(termoDeBuscaSeguro("x)or(name.ilike.*")).toBe("xornameilike");
    expect(termoDeBuscaSeguro('"%_\\/;')).toBe("");
  });

  it("limita o tamanho", () => {
    expect(termoDeBuscaSeguro("a".repeat(200))).toHaveLength(80);
  });

  it("o pré-cadastro usa o termo seguro no filtro .or()", () => {
    const src = readFileSync("src/lib/pre-registration.server.ts", "utf8");
    expect(src).toMatch(/termoDeBuscaSeguro\(data\.search/);
    expect(src).not.toMatch(/data\.search\.replace\(/);
  });
});
