// Espelho da regra do CNPJ (R66, migração 20261124003602): a da tela (cnpjValido) e a do banco
// (tests/sql/cnpj-valido-no-banco.sql) usam a MESMA lista de casos, e este teste garante que elas não se separam.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cnpjValido } from "@/lib/comum/cnpj";

type Caso = { cnpj: string; valido: boolean };

const casos = JSON.parse(readFileSync("tests/fixtures/cnpjs.json", "utf8")) as Caso[];

function casosDoTesteSql(): Caso[] {
  const sql = readFileSync("tests/sql/cnpj-valido-no-banco.sql", "utf8");
  const trecho = sql.split("-- casos:inicio")[1]?.split("-- casos:fim")[0] ?? "";
  // E'...' traz os espaços invisíveis escritos como no JSON (\t, \u00a0)
  return [...trecho.matchAll(/\((E?)'([^']*)',\s*(true|false)\)/g)].map((m) => ({
    cnpj: m[1] ? (JSON.parse(`"${m[2]}"`) as string) : m[2]!,
    valido: m[3] === "true",
  }));
}

describe("CNPJ: a tela e o banco", () => {
  it("o teste SQL usa exatamente a lista da fixture, com os dois formatos", () => {
    expect(casosDoTesteSql()).toEqual(casos);
    expect(casos.some((c) => c.valido && /[A-Z]/.test(c.cnpj))).toBe(true);
    expect(casos.some((c) => c.valido && /^\d{14}$/.test(c.cnpj))).toBe(true);
  });

  it.each(casos)("$cnpj: $valido", ({ cnpj, valido }) => {
    expect(cnpjValido(cnpj)).toBe(valido);
  });
});
