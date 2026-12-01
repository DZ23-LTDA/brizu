import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// docs/deploy/pos-voo-migracoes.sql: o passo 1 mostra a permissão do
// is_super_admin linha a linha; o 1b (TRAVA) repete o MESMO cálculo e dá erro
// se algo estiver errado (o psql com ON_ERROR_STOP sai com código != 0).
// O SQL Editor do Supabase não reaproveita consulta entre passos, então o
// cálculo é copiado: este teste impede que as duas cópias divirjam (a trava
// validaria uma regra antiga e daria falso verde).
const sql = readFileSync("docs/deploy/pos-voo-migracoes.sql", "utf8").replace(/\r\n/g, "\n");

function passo1(): string {
  const ini = sql.indexOf("with fn as (");
  const fim = sql.indexOf("\n order by 1;", ini);
  expect(ini).toBeGreaterThan(-1);
  expect(fim).toBeGreaterThan(ini);
  return sql.slice(ini, fim).trim();
}

function subconsultaDaTrava(): string {
  const trava = sql.indexOf("-- 1b) TRAVA");
  expect(trava).toBeGreaterThan(-1);
  const ini = sql.indexOf("from (\n", trava) + "from (\n".length;
  const fim = sql.indexOf("\n  ) passo1;", ini);
  expect(fim).toBeGreaterThan(ini);
  return sql.slice(ini, fim).trim();
}

describe("pós-voo das migrações", () => {
  it("a trava 1b usa exatamente o mesmo cálculo do passo 1", () => {
    expect(subconsultaDaTrava()).toBe(passo1());
  });

  it("a trava transforma bloqueador em ERRO (não só numa linha false)", () => {
    const trava = sql.slice(sql.indexOf("-- 1b) TRAVA"));
    expect(trava).toMatch(/'BLOQUEADOR is_super_admin: '[\s\S]*\)::int::text/);
    expect(trava).toMatch(/count\(\*\) = 4 and bool_and\(certo\)/);
    // menos de 4 linhas também é erro (o texto do bloqueador nunca fica nulo)
    expect(trava).toMatch(/coalesce\(string_agg\([\s\S]*'esperadas 4 linhas, vieram '/);
  });

  it("confere os quatro papéis com a expectativa das migrações", () => {
    expect(passo1()).toContain(
      "values ('authenticated', true), ('service_role', true), ('anon', false), ('PUBLIC', false)",
    );
  });
});
