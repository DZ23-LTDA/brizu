/**
 * Cada migração tem de funcionar na mesma conexão das outras: o `supabase db push` aplica todas numa sessão só. Entre uma
 * e outra a CLI roda RESET ALL, que desfaz os SET mas não apaga função nem tabela temporária; o psql, com vários -f, não
 * faz nem isso. O ensaio local abre uma conexão por arquivo e não acusa.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { sobrasDeSessao } from "../support/sobras-de-sessao";

const PASTA = join(process.cwd(), "supabase/migrations");

/** Já no GitHub e sem mexer nelas. O que está escrito aqui é exatamente o que sobra: mudou, o teste pede revisão. */
const JA_PUBLICADAS: Record<string, { motivo: string; sobras: string[] }> = {
  "20261124000000_brizu_schema_inicial.sql": {
    motivo:
      "cabeçalho gerado pelo pg_dump. É a primeira de um banco vazio, e o RESET ALL da CLI desfaz estes SET antes da segunda",
    sobras: [
      "SET statement_timeout sem LOCAL",
      "SET lock_timeout sem LOCAL",
      "SET idle_in_transaction_session_timeout sem LOCAL",
      "SET transaction_timeout sem LOCAL",
      "SET client_encoding sem LOCAL",
      "SET standard_conforming_strings sem LOCAL",
      "set_config(..., false) vale para a sessão",
      "SET check_function_bodies sem LOCAL",
      "SET xmloption sem LOCAL",
      "SET client_min_messages sem LOCAL",
      "SET row_security sem LOCAL",
      "SET default_tablespace sem LOCAL",
      "SET default_table_access_method sem LOCAL",
    ],
  },
};

describe("migração não deixa nada na conexão", () => {
  it("nenhum arquivo deixa sobra além das já publicadas, e nenhuma exceção está velha", () => {
    const arquivos = readdirSync(PASTA).filter((f) => f.endsWith(".sql"));
    expect(arquivos.length).toBeGreaterThan(200);
    const achadas = Object.fromEntries(
      arquivos
        .map((f) => [f, sobrasDeSessao(readFileSync(join(PASTA, f), "utf8"))] as const)
        .filter(([, sobras]) => sobras.length > 0),
    );
    expect(achadas).toEqual(
      Object.fromEntries(Object.entries(JA_PUBLICADAS).map(([f, e]) => [f, e.sobras])),
    );
  });

  const CRIA =
    "CREATE FUNCTION pg_temp.f(_a regprocedure, _b text DEFAULT 'x') RETURNS void AS $$ SELECT 1; $$;";

  it.each([
    ["função sem DROP", CRIA],
    ["DROP antes de criar", `DROP FUNCTION IF EXISTS pg_temp.f(regprocedure, text); ${CRIA}`],
    ["DROP de outra assinatura", `${CRIA} DROP FUNCTION pg_temp.f(text);`],
    ["DROP de outra função", `${CRIA} DROP FUNCTION pg_temp.g(regprocedure, text);`],
    ["DROP dentro de comentário", `${CRIA} -- DROP FUNCTION pg_temp.f(regprocedure, text);`],
    ["tabela temporária", "CREATE TEMP TABLE antes AS SELECT 1;"],
    [
      "tabela temporária que guarda as linhas",
      "CREATE TEMPORARY TABLE a (x int) ON COMMIT DELETE ROWS;",
    ],
    ["tabela em pg_temp", "CREATE TABLE pg_temp.a (x int);"],
    ["tabela dentro de DO", "DO $x$ BEGIN CREATE TEMP TABLE a (x int); END $x$;"],
    ["SET", "SET lock_timeout = '5s';"],
    ["SET SESSION", "SET SESSION search_path TO public;"],
    ["SET ROLE com RESET ALL, que não devolve o papel", "SET ROLE anon; RESET ALL;"],
    ["SET SESSION AUTHORIZATION com RESET ALL", "SET SESSION AUTHORIZATION anon; RESET ALL;"],
    ["SET dentro de DO", "DO $$ BEGIN IF true THEN SET statement_timeout = 0; END IF; END $$;"],
    ["set_config da sessão", "SELECT pg_catalog.set_config('search_path', '', false);"],
  ])("acusa: %s", (_caso, sql) => {
    expect(sobrasDeSessao(sql)).toHaveLength(1);
  });

  it.each([
    ["função apagada pela assinatura", `${CRIA} DROP FUNCTION pg_temp.f(regprocedure, text);`],
    ["função apagada pelo nome", `${CRIA} DROP FUNCTION pg_temp.f;`],
    ["tabela com ON COMMIT DROP", "CREATE TEMP TABLE a ON COMMIT DROP AS SELECT 1;"],
    ["tabela apagada", "CREATE TEMP TABLE a (x int); DROP TABLE a;"],
    ["SET LOCAL", "SET LOCAL lock_timeout = '5s';"],
    ["SET desfeito", "SET lock_timeout = '5s'; RESET lock_timeout;"],
    ["SET ROLE desfeito", "SET ROLE anon; RESET ROLE;"],
    ["autorização devolvida", "SET SESSION AUTHORIZATION anon; RESET SESSION AUTHORIZATION;"],
    [
      "DO com comentário e SET LOCAL",
      "-- SET a.b = 1;\nDO $$ BEGIN SET LOCAL a.b = 1; PERFORM 1; END $$;",
    ],
    ["set_config da transação", "SELECT set_config('a.b', 'x', true);"],
    ["SET de função e de UPDATE", "ALTER FUNCTION f() SET search_path = ''; UPDATE t SET a = 1;"],
    ["SET no corpo de uma função", "CREATE FUNCTION f() RETURNS void AS $$ SET a.b = 1; $$;"],
    ["SET CONSTRAINTS", "SET CONSTRAINTS ALL DEFERRED;"],
  ])("não acusa: %s", (_caso, sql) => {
    expect(sobrasDeSessao(sql)).toEqual([]);
  });
});
