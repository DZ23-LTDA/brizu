// Espelho do apelido de quem é atendido (R61, migração 20261124003165): a regra
// da tela (src/lib/comum/apelido.ts) e a do banco (letra A de
// tests/sql/atendido-da-ficha.sql) usam os mesmos casos. O teste confere que os
// casos simples daqui estão escritos no teste do banco, para as duas listas não
// se separarem.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { apelidoValido, normalizarApelido } from "@/lib/comum/apelido";

const VALIDOS = [
  "Pedro",
  "Ana Maria",
  "D'Ávila",
  "João-Pedro",
  "Zoë",
  "Łukasz",
  "Bá",
  "a".repeat(40),
];
const INVALIDOS = [
  "A",
  "a".repeat(41),
  "Pedro\nSilva",
  "Pedro\tSilva",
  "*Pedro*",
  "_Pedro_",
  "~Pedro~",
  "`Pedro`",
  "Pedro 2",
  "11999998888",
  "pedro.com",
  "Ana  Maria",
  " Ana",
  "Ana ",
  "<b>Ana</b>",
  "😀Ana",
  "--",
  "''",
  "Ana/Maria",
  "Ana:Maria",
  "@ana",
];

function literalSql(texto: string): string {
  return `'${texto.replaceAll("'", "''")}'`;
}

describe("apelido (espelho do banco)", () => {
  it("os casos simples estão no teste do banco", () => {
    const sql = readFileSync("tests/sql/atendido-da-ficha.sql", "utf8");
    const letraA = sql.split("-- A) apelido")[1]?.split("-- montagem:")[0] ?? "";
    const simples = [...VALIDOS, ...INVALIDOS].filter((v) => !/[\n\t]/.test(v) && v.length < 40);
    expect(simples.length).toBeGreaterThan(20);
    for (const v of simples) expect(letraA).toContain(literalSql(v));
  });

  it.each(VALIDOS)("aceita %j", (v) => {
    expect(apelidoValido(v)).toBe(true);
  });

  it.each(INVALIDOS)("recusa %j", (v) => {
    expect(apelidoValido(v)).toBe(false);
  });

  it("recusa nulo e vazio", () => {
    expect(apelidoValido(null)).toBe(false);
    expect(apelidoValido(undefined)).toBe(false);
    expect(apelidoValido("")).toBe(false);
  });

  it("normaliza como o banco", () => {
    expect(normalizarApelido("  Ana\n  Maria\t ")).toBe("Ana Maria");
    expect(normalizarApelido("D’Ávila")).toBe("D'Ávila");
    expect(normalizarApelido(" \n ")).toBeNull();
    expect(normalizarApelido(null)).toBeNull();
  });

  it("o que a pessoa digita com espaço sobrando passa depois de normalizar", () => {
    expect(apelidoValido("  Ana   Maria ")).toBe(false);
    expect(apelidoValido(normalizarApelido("  Ana   Maria "))).toBe(true);
  });
});
