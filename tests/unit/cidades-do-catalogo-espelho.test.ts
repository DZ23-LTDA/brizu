import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizarComoOBanco } from "@/lib/marketplace/cidades-do-catalogo";

/**
 * A tabela de nomes vive em tests/sql/cidades-normalizacao-espelho.sql, onde é provada
 * contra a função do banco. Aqui a MESMA tabela é provada contra o servidor: se os dois
 * lados passam, eles dão o mesmo resultado para estes nomes.
 */
const ESPELHO = readFileSync("tests/sql/cidades-normalizacao-espelho.sql", "utf8");
const MIGRACAO = readFileSync(
  "supabase/migrations/20261124003115_brizu_busca_sem_acento.sql",
  "utf8",
);
const MODULO = readFileSync("src/lib/marketplace/cidades-do-catalogo.ts", "utf8");

const texto = (sql: string) => sql.replaceAll("''", "'");

function casosDoEspelho(): { nome: string; esperado: string | null }[] {
  const linha = /^\s*\('((?:[^']|'')*)', (?:'((?:[^']|'')*)'|(NULL))\),?\s*$/;
  return ESPELHO.split("\n").flatMap((l) => {
    const m = linha.exec(l);
    return m ? [{ nome: texto(m[1]!), esperado: m[3] ? null : texto(m[2]!) }] : [];
  });
}

describe("normalização de cidade: o servidor confere com a tabela provada no banco", () => {
  const casos = casosDoEspelho();

  it("lê todos os casos que o arquivo SQL declara", () => {
    const declarados = Number(/deveria ter (\d+) casos/.exec(ESPELHO)?.[1]);
    expect(casos.length).toBe(declarados);
    expect(casos.length).toBeGreaterThanOrEqual(25);
  });

  it.each(casos)("[$nome] vira [$esperado]", ({ nome, esperado }) => {
    expect(normalizarComoOBanco(nome)).toBe(esperado);
  });

  it("as duas listas de troca de acento são as da função do banco, letra por letra", () => {
    const onde = MIGRACAO.indexOf("FUNCTION private.brizu_normalizar_busca");
    expect(onde, "a função do banco não está mais nesta migração").toBeGreaterThanOrEqual(0);
    const funcao = MIGRACAO.slice(onde);
    const doBanco = /translate\(_texto,\s*'([^']+)',\s*'([^']+)'\)/.exec(funcao);
    expect(doBanco).not.toBeNull();
    expect(MODULO).toContain(`const COM_ACENTO = "${doBanco![1]}";`);
    expect(MODULO).toContain(`const SEM_ACENTO = "${doBanco![2]}";`);
  });

  it("trata como espaço exatamente os caracteres que o banco trata", () => {
    const codigos = (nome: string) =>
      new RegExp(`\\b${nome} constant integer\\[\\] := ARRAY\\[([\\d,]+)\\]`)
        .exec(ESPELHO)![1]!
        .split(",")
        .map(Number);
    const espacos = codigos("espacos");
    const naoEspacos = codigos("nao_espacos");
    expect(espacos.length).toBeGreaterThanOrEqual(29);
    // nem um a mais: a lista do módulo é a do arquivo SQL
    const doModulo = /const ESPACOS_DO_BANCO = new Set\(\[([\d,\s]+)\]\)/.exec(MODULO)![1]!;
    expect(doModulo.split(",").map(Number).filter(Boolean)).toEqual(espacos);
    expect(naoEspacos).toEqual([6158, 8203, 65279]);
    for (const c of espacos) {
      expect(normalizarComoOBanco(`a${String.fromCodePoint(c)}b`), `código ${c}`).toBe("a b");
    }
    for (const c of naoEspacos) {
      expect(normalizarComoOBanco(`a${String.fromCodePoint(c)}b`), `código ${c}`).toBe(
        `a${String.fromCodePoint(c)}b`,
      );
    }
  });

  it("hífen e apóstrofo não são mexidos: grafias com e sem eles são cidades diferentes", () => {
    expect(normalizarComoOBanco("Mogi-Guaçu")).not.toBe(normalizarComoOBanco("Mogi Guaçu"));
    expect(normalizarComoOBanco("D'Oeste")).not.toBe(normalizarComoOBanco("D’Oeste"));
  });
});
