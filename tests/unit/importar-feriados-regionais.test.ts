/**
 * Roteiro de importação dos feriados regionais (scripts/feriados/
 * importar-feriados-regionais.mjs): só confere a forma dos arquivos e monta
 * uma chamada SQL única; quem valida linha a linha é o banco
 * (tests/sql/feriados-regionais-importacao.sql).
 */
import { describe, expect, it } from "vitest";

import * as roteiro from "../../scripts/feriados/importar-feriados-regionais.mjs";

const COMMIT = "f89f5bd7eac7397b477beb0dd5ce26d5d2449919";
const linha = {
  data: "09/07/2026",
  nome: "Revolução Constitucionalista",
  tipo: "ESTADUAL",
  descricao: "",
  uf: "SP",
  codigo_ibge: null,
};

describe("importar-feriados-regionais", () => {
  it("a URL aponta para um commit fixo, o tipo e o ano", () => {
    expect(roteiro.urlDoArquivo(COMMIT, "municipal", 2026)).toBe(
      `https://raw.githubusercontent.com/joaopbini/feriados-brasil/${COMMIT}/dados/feriados/municipal/json/2026.json`,
    );
    expect(roteiro.COMMIT_PADRAO).toMatch(/^[0-9a-f]{40}$/);
    expect(() => roteiro.urlDoArquivo("main", "municipal", 2026)).toThrow(/SHA de 40/);
    expect(() => roteiro.urlDoArquivo(COMMIT, "facultativo" as "estadual", 2026)).toThrow(
      /tipo inválido/,
    );
    expect(() => roteiro.urlDoArquivo(COMMIT, "estadual", 1999)).toThrow(/ano inválido/);
  });

  it("recusa arquivo fora da forma, sem chegar ao banco", () => {
    expect(() => roteiro.conferirForma("{", "estadual")).toThrow(/não é JSON válido/);
    expect(() => roteiro.conferirForma("[]", "estadual")).toThrow(/lista não vazia/);
    expect(() => roteiro.conferirForma("[1]", "estadual")).toThrow(/#1: não é um objeto/);
    const semCodigo = { ...linha } as Record<string, unknown>;
    delete semCodigo.codigo_ibge;
    expect(() => roteiro.conferirForma(JSON.stringify([linha, semCodigo]), "estadual")).toThrow(
      /#2: falta o campo codigo_ibge/,
    );
    expect(roteiro.conferirForma(JSON.stringify([linha]), "estadual")).toHaveLength(1);
  });

  it("monta uma chamada só, em transação, com a versão (commit + SHA-256) e o JSON intacto", () => {
    const estadual = JSON.stringify([{ ...linha, nome: "Dia d'Oeste $estaduais$" }]);
    const municipal = JSON.stringify([
      { ...linha, tipo: "MUNICIPAL", codigo_ibge: 3509502, nome: "Campinas" },
    ]);
    const sql = roteiro.montarSql({ ano: 2026, commit: COMMIT, estadual, municipal });
    expect(sql).toMatch(/^-- Gerado por/);
    expect(sql).toContain("BEGIN;\nSELECT private.brizu_importar_feriados_regionais(\n  2026, ");
    expect(sql.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(sql).toContain(
      `'${COMMIT} estadual:${roteiro.sha256(estadual)} municipal:${roteiro.sha256(municipal)}'`,
    );
    expect(sql).toContain("feriados-brasil (github.com/joaopbini/feriados-brasil, licença MIT)");
    // arquivos de pasta local: a versão não finge o commit da fonte
    expect(roteiro.montarSql({ ano: 2026, commit: null, estadual, municipal })).toContain(
      `'pasta-local estadual:${roteiro.sha256(estadual)} municipal:`,
    );
    // o delimitador muda quando o texto já tem o padrão; o JSON vai literal
    expect(sql).toContain(`$estaduais1$${estadual}$estaduais1$::jsonb`);
    expect(sql).toContain(`$municipais$${municipal}$municipais$::jsonb`);
  });

  it("só um ERROR do banco diz que nada mudou; falha de conexão é resultado incerto", () => {
    expect(roteiro.explicarResultado(2026, 0, ' {"ano": 2026} ', "")).toBe(
      'carga de 2026 aplicada: {"ano": 2026}',
    );
    expect(
      roteiro.explicarResultado(
        2026,
        3,
        "",
        "psql:<stdin>:6: ERROR:  carga de 2026 recusada inteira",
      ),
    ).toMatch(/^carga de 2026 recusada pelo banco \(nada mudou\)/);
    const incerto = roteiro.explicarResultado(2026, 1, "", "error during connect: pipe closed");
    expect(incerto).toMatch(/^resultado incerto da carga de 2026/);
    expect(incerto).toContain("public.brizu_feriados_regionais_cargas where ano = 2026");
    // erro depois de iniciar (tempo, E/S) não vira "não rodou": fica incerto
    expect(
      roteiro.explicarResultado(2026, null, "", "erro ao rodar: spawnSync docker ETIMEDOUT"),
    ).toMatch(/^resultado incerto da carga de 2026/);
    expect(() => roteiro.explicarResultado(Number("2026; drop"), 1, "", "")).toThrow(
      /ano inválido/,
    );
    expect(() =>
      roteiro.montarSql({ ano: Number.NaN, commit: null, estadual: "[]", municipal: "[]" }),
    ).toThrow(/ano inválido/);
    expect(roteiro.explicarResultado(2026, null, "", "", "spawnSync docker ENOENT")).toBe(
      "a carga de 2026 não rodou (nada foi enviado ao banco): spawnSync docker ENOENT",
    );
  });
});
