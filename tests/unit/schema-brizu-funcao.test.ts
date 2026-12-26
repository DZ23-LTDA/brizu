import { describe, expect, it } from "vitest";
import { atributosDaFuncao, eventosDaMigracao, funcao } from "../support/schema-brizu";

describe("funcao() devolve a definição vigente, no schema certo", () => {
  it("public.x nunca recebe o corpo de private.x de mesmo nome", () => {
    const pub = funcao("public.brizu_recurso_liberado");
    expect(pub).not.toMatch(/function\s+private\./i);
  });

  it("cancel_appointment vigente é a da migração mais nova (avisos pós-transição)", () => {
    expect(funcao("public.cancel_appointment")).toContain("brizu.avisar_cliente");
  });

  it("atributos escritos depois do corpo ($$ LANGUAGE ... SECURITY DEFINER ...;) entram no bloco", () => {
    const sql = `create or replace function public.x_teste(a int) returns int as $$
  select a + 1
$$ language sql security definer set search_path = pg_catalog;
grant execute on function public.x_teste(int) to service_role;`;
    const [evento] = eventosDaMigracao(sql, "public.x_teste");
    expect(evento?.bloco).toMatch(/security definer/i);
    expect(evento?.bloco).toMatch(/set search_path = pg_catalog;$/);
    expect(evento?.bloco).not.toContain("grant execute");
  });

  it("função recriada dentro de EXECUTE $ddl$ tem o corpo inteiro", () => {
    const sql = `DO $m$ BEGIN
  EXECUTE $ddl$
    CREATE OR REPLACE FUNCTION public.x_teste(a int) RETURNS int LANGUAGE sql STRICT
    AS $function$ select a $function$
  $ddl$;
END $m$;`;
    const [evento] = eventosDaMigracao(sql, "public.x_teste");
    expect(evento?.bloco).toContain("select a");
    expect(evento?.bloco).toContain("STRICT");
  });

  it("DROP FUNCTION tira a sobrecarga apagada (com apelido de tipo: timestamptz)", () => {
    const sql = `drop function if exists public.x_teste(uuid, timestamptz);
create function public.x_teste(_a uuid, _b timestamp with time zone) returns int as $$ select 1 $$ language sql;`;
    const eventos = eventosDaMigracao(sql, "public.x_teste");
    expect(eventos.map((e) => (e.bloco ? "cria" : "apaga"))).toEqual(["apaga", "cria"]);
  });

  it("DROP com numeric(10,2) e timestamp sem fuso não apaga a sobrecarga com fuso", () => {
    const sql = `create function public.x_teste(_a numeric(10,2), _b timestamp with time zone) returns int as $$ select 1 $$ language sql;
create function public.x_teste(_a numeric(10,2), _b timestamp without time zone) returns int as $$ select 2 $$ language sql;
drop function public.x_teste(numeric(10,2), timestamp);`;
    const [criaComFuso, criaSemFuso, apaga] = eventosDaMigracao(sql, "public.x_teste");
    expect(criaComFuso?.bloco).toContain("select 1");
    expect(criaSemFuso?.bloco).toContain("select 2");
    // a assinatura apagada é a SEM fuso (numeric,timestamp), não a com fuso
    expect(apaga?.apaga).toBe("numeric,timestamp");
  });

  it("atributos de segurança: SECURITY DEFINER e search_path (sem engolir o SET seguinte)", () => {
    const bloco = `create or replace function public.x_teste() returns void
    language plpgsql security definer
    set search_path to 'pg_catalog', 'public'
    set lock_timeout to '5s'
    as $$ begin perform 1; end $$;`;
    expect(atributosDaFuncao(bloco)).toEqual({ definer: true, searchPath: "pg_catalog,public" });
    expect(
      atributosDaFuncao("create function public.y() returns int as $$ select 1 $$ language sql;"),
    ).toEqual({
      definer: false,
      searchPath: null,
    });
  });

  it("CREATE e DROP dentro de comentário não contam, e o corpo guarda os comentários", () => {
    const sql = `-- create or replace function public.x_teste(a int) returns int as $$ select 9 $$;
create function public.x_teste(_a uuid) returns int as $$
  -- comentário do corpo
  select 1
$$ language sql;`;
    const eventos = eventosDaMigracao(sql, "public.x_teste");
    expect(eventos).toHaveLength(1);
    expect(eventos[0]?.bloco).toContain("-- comentário do corpo");
  });

  it("DROP dentro de comentário não apaga a função viva", () => {
    const sql = `create function public.x_teste(_a uuid) returns int as $$ select 1 $$ language sql;
-- antes: drop function public.x_teste(uuid);`;
    const eventos = eventosDaMigracao(sql, "public.x_teste");
    expect(eventos.map((e) => (e.bloco ? "cria" : "apaga"))).toEqual(["cria"]);
  });

  it("brizu_criar_override vigente tem uma só versão (a sobrecarga apagada na 001380 sai)", () => {
    const blocos = funcao("public.brizu_criar_override").match(
      /function public\.brizu_criar_override/gi,
    );
    expect(blocos).toHaveLength(1);
  });
});
