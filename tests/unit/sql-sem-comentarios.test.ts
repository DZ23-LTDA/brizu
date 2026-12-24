import { describe, expect, it } from "vitest";

import { problemasDeTransacaoUnica, soComandos } from "../support/sql-sem-comentarios";

// Migração pequena de exemplo: uma transação, os dois prazos, uma reescrita e um corpo de função que
// tem BEGIN e comentário por dentro (não contam).
const base = [
  "-- cabeçalho: ALTER TABLE aqui é comentário",
  "BEGIN;",
  "SET LOCAL lock_timeout = '5s';",
  "SET LOCAL statement_timeout = '60s';",
  "ALTER TABLE public.t",
  "  ADD COLUMN a text;",
  "CREATE FUNCTION public.f() RETURNS void LANGUAGE plpgsql AS $f$",
  "BEGIN",
  "  -- dentro do corpo",
  "  PERFORM 1;",
  "END",
  "$f$;",
  "COMMIT;",
  "",
].join("\n");
const esperado = { lockTimeout: "5s", statementTimeout: "60s", alterTable: 1, addColumn: 1 };
const prazos = "SET LOCAL statement_timeout = '60s';\n";
const confere = (sql: string) => problemasDeTransacaoUnica(sql, esperado);

describe("soComandos", () => {
  it("preserva o tamanho, as linhas e o que é comando", () => {
    expect(soComandos(base)).toHaveLength(base.length);
    expect(soComandos(base).split("\n")).toHaveLength(base.split("\n").length);
    expect(soComandos(base)).toContain("ALTER TABLE public.t");
    expect(soComandos(base)).not.toContain("cabeçalho");
    expect(soComandos(base)).not.toContain("PERFORM");
  });

  it("esvazia o miolo das strings e mantém as aspas", () => {
    expect(soComandos("SELECT 'a -- b', E'c\\' -- d', 'e''f';")).toBe(
      "SELECT '      ', E'        ', '    ';",
    );
  });

  it("identificador entre aspas duplas não abre comentário", () => {
    expect(soComandos('SELECT 1 AS "a--b"; -- fim')).toBe('SELECT 1 AS "a--b";       ');
  });

  it("$ grudado em identificador não abre dollar-quote", () => {
    expect(soComandos("SELECT preco$b$ FROM t; -- x")).toBe("SELECT preco$b$ FROM t;     ");
  });

  it("$ grudado em identificador não ASCII também não abre dollar-quote", () => {
    expect(soComandos("SELECT ação$b$ FROM t; -- x")).toBe("SELECT ação$b$ FROM t;     ");
  });

  it("dollar-quote logo depois de outro fechado abre de novo", () => {
    expect(soComandos("SELECT $a$x$a$$b$COMMIT;$b$;")).toBe("SELECT                     ;");
  });

  it('identificador com "" interno passa inteiro', () => {
    expect(soComandos('SELECT 1 AS "a""--b"; -- fim')).toBe('SELECT 1 AS "a""--b";       ');
  });

  it("U&'', B'' e X'' são strings comuns: o miolo some", () => {
    expect(soComandos("SELECT U&'a--b', B'101', X'1F';")).toBe("SELECT U&'    ', B'   ', X'  ';");
  });

  it("comentário de bloco aninhado só fecha quando a profundidade zera", () => {
    expect(soComandos("/* a /* b */ ainda comentário */ SELECT 1;").trim()).toBe("SELECT 1;");
  });
});

describe("problemasDeTransacaoUnica", () => {
  it("a migração de exemplo passa", () => {
    expect(confere(base)).toEqual([]);
  });

  // equivalentes: mudam a forma, não os comandos
  it.each([
    [
      "minúsculas e espaços",
      base.replace("ALTER TABLE public.t\n  ADD COLUMN", "alter  table public.t\n    add   column"),
    ],
    [
      "comentário citando ALTER TABLE",
      base.replace(prazos, `${prazos}-- aqui não há ALTER TABLE nem ADD COLUMN; 'aspas'\n`),
    ],
    [
      "comentário aninhado inerte",
      base.replace(prazos, `${prazos}/* a /* b */ ALTER TABLE x; COMMIT; */\n`),
    ],
    ["identificador com --", base.replace(prazos, `${prazos}SELECT 1 AS "a--b";\n`)],
    ["identificador com ; e COMMIT", base.replace(prazos, `${prazos}SELECT 1 AS "x;COMMIT;";\n`)],
  ])("equivalente passa: %s", (_nome, sql) => {
    expect(confere(sql)).toEqual([]);
  });

  // negativos: cada um quebra uma regra de verdade
  it.each([
    ["tudo dentro de comentário aninhado", `/* externo /* interno */\n${base}\n*/\nSELECT 1;\n`],
    ["tudo dentro de E''", `SELECT E'\\' ${base.replace(/'/g, "''")}';\n`],
    ["tudo dentro de $falso$", `SELECT $falso$\n${base}$falso$;\n`],
    [
      "ALTER TABLE só numa string",
      base.replace(
        "ALTER TABLE public.t\n",
        "SELECT 'ALTER TABLE public.t';\nUPDATE public.t SET a = a\n",
      ),
    ],
    ["COMMIT no meio", base.replace(prazos, `${prazos}COMMIT;\nBEGIN;\n`)],
    ["END no meio", base.replace(prazos, `${prazos}END;\n`)],
    ["ROLLBACK no meio", base.replace(prazos, `${prazos}ROLLBACK;\n`)],
    ["BEGIN WORK no meio", base.replace(prazos, `${prazos}COMMIT; BEGIN WORK;\n`)],
    [
      "SAVEPOINT e ROLLBACK TO",
      base.replace(prazos, `${prazos}SAVEPOINT s; ROLLBACK TO SAVEPOINT s;\n`),
    ],
    [
      "COMMIT depois de identificador não ASCII com $",
      base.replace(prazos, `${prazos}SELECT ação$b$ FROM t; COMMIT; SELECT 1 AS x$b$;\n`),
    ],
    [
      "ALTER TABLE depois de identificador com $",
      base.replace(prazos, `${prazos}SELECT preco$b$ FROM t; ALTER TABLE t ADD COLUMN z text;\n`),
    ],
    ["comando antes do BEGIN", `CREATE INDEX x ON public.t (a);\n${base}`],
    ["comando depois do COMMIT", `${base}UPDATE public.t SET a = NULL;\n`],
    ["ALTER TABLE extra", base.replace(prazos, `${prazos}ALTER TABLE public.t DROP COLUMN b;\n`)],
    [
      "ADD COLUMN só em comentário",
      base.replace(
        "  ADD COLUMN a text;",
        "  -- ADD COLUMN a text;\n  ALTER COLUMN a SET NOT NULL;",
      ),
    ],
    ["prazo diferente", base.replace("lock_timeout = '5s'", "lock_timeout = '10s'")],
    [
      "prazo diferente com comentário citando o certo",
      base.replace(
        "SET LOCAL lock_timeout = '5s';",
        "-- lock_timeout = '5s'\nSET LOCAL lock_timeout = '10s';",
      ),
    ],
  ])("negativo falha: %s", (_nome, sql) => {
    expect(confere(sql)).not.toEqual([]);
  });
});
