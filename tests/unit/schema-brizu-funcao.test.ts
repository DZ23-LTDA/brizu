import { describe, expect, it } from "vitest";
import {
  aplicarEventos,
  atributosDaFuncao,
  eventosDaMigracao,
  funcao,
} from "../support/schema-brizu";

describe("funcao() devolve a definição vigente, no schema certo", () => {
  it("public.x nunca recebe o corpo de private.x de mesmo nome", () => {
    const pub = funcao("public.brizu_recurso_liberado");
    expect(pub).not.toMatch(/function\s+private\./i);
  });

  it("cancel_appointment vigente é a da migração mais nova (avisos pós-transição)", () => {
    expect(funcao("public.cancel_appointment")).toContain("brizu.avisar_cliente");
  });

  it("PROCEDURE é lida como a função: criar, recriar e apagar", () => {
    const sql = `DROP PROCEDURE IF EXISTS public.x_teste();
create or replace procedure public.x_teste() language plpgsql as $$ begin commit; end $$;`;
    const [apaga, cria] = eventosDaMigracao(sql, "public.x_teste");
    expect(apaga?.apaga).toBe("");
    expect(cria?.bloco).toContain("begin commit; end");
    // a 003182 apaga a função e cria a procedure de mesmo nome
    expect(funcao("public.brizu_estender_bloqueios_semanais")).toContain("CREATE PROCEDURE");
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

  it("SET SCHEMA: a função sai de um nome e chega ao outro com o corpo que tinha (003538)", () => {
    const sql = `alter function public.x_teste(uuid, timestamptz) set schema private;`;
    const tipos = "uuid,timestamptz";
    expect(eventosDaMigracao(sql, "public.x_teste")).toEqual([{ pos: 0, apaga: tipos }]);
    expect(eventosDaMigracao(sql, "private.x_teste")).toEqual([
      { pos: 0, chega: { de: "public.x_teste", assinatura: tipos } },
    ]);
    expect(eventosDaMigracao(`-- ${sql}`, "private.x_teste")).toEqual([]);
    expect(eventosDaMigracao(`/* ${sql} */`, "private.x_teste")).toEqual([]);

    const miolo = funcao("private.lgpd_pedir_exclusao_na_loja");
    expect(miolo).toMatch(/function\s+private\.lgpd_pedir_exclusao_na_loja\(/i);
    expect(miolo).toContain("lgpd_pedidos_titular");
    const porta = funcao("public.lgpd_pedir_exclusao_na_loja");
    expect(porta.match(/create\s+(?:or\s+replace\s+)?function/gi)).toHaveLength(1);
    expect(porta).toContain("_sessao text");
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

  describe("mudança por trecho (pg_temp.trocar)", () => {
    const cria = `create function public.x_teste(_a uuid, _b timestamp with time zone) returns int as $$ select 1 + 2 $$ language sql;
create function public.x_teste(_a uuid) returns int as $$ select 1 $$ language sql;`;
    const vigente = (sql: string) =>
      aplicarEventos("public.x_teste", new Map(), eventosDaMigracao(sql, "public.x_teste"));

    it("troca só na sobrecarga citada, com aspas ou com cifrão, e em ordem", () => {
      const v = vigente(`${cria}
SELECT pg_temp.trocar('public.x_teste(uuid, timestamptz)',
$de$select 1$de$,
$para$select 7 -- it's $1
$para$);
SELECT pg_temp.trocar('public.x_teste(uuid, timestamptz)', '+ 2', '+ ''3''');`);
      expect(v.get("uuid,timestamptz")).toContain("$$ select 7 -- it's $1\n + '3' $$");
      expect(v.get("uuid")).toContain("$$ select 1 $$");
    });

    it.each([
      ["ausente", "select 9"],
      ["repetido", "e"],
    ])("trecho %s: erro, como na migração", (_nome, de) => {
      expect(() =>
        vigente(`${cria}\nSELECT pg_temp.trocar('public.x_teste(uuid)', '${de}', 'z');`),
      ).toThrow("trecho não encontrado 1 vez(es) em public.x_teste(uuid)");
    });

    it("troca comentada não conta, e função que não existe é erro", () => {
      const comentada = `${cria}\n-- SELECT pg_temp.trocar('public.x_teste(uuid)', 'select 1', 'z');`;
      expect(vigente(comentada).get("uuid")).toContain("select 1");
      expect(() => vigente("SELECT pg_temp.trocar('public.x_teste(uuid)', 'a', 'b');")).toThrow(
        "public.x_teste(uuid)",
      );
    });

    it("4º argumento: troca todas, e a contagem tem de ser exata", () => {
      const com = (vezes: string) => {
        const sql = `create function public.y() returns int as $$ select 5 + 5 $$ language sql;
SELECT pg_temp.trocar('public.y()', $t$5$t$, $t$7
  - 1$t$${vezes});`;
        return aplicarEventos("public.y", new Map(), eventosDaMigracao(sql, "public.y")).get("");
      };
      expect(com(", 2")).toContain("select 7\n  - 1 + 7\n  - 1 $$");
      expect(() => com("")).toThrow("trecho não encontrado 1 vez(es) em public.y()");
      expect(() => com(", 3")).toThrow("trecho não encontrado 3 vez(es) em public.y()");
      expect(() => com(", 0")).toThrow("trecho não encontrado 0 vez(es) em public.y()");
    });

    it("o fim dos parâmetros vale como o pg_get_functiondef escreve: NULL::tipo e numa linha só", () => {
      const sql = (de: string) => `create function public.y(
  _a uuid,
  _b integer DEFAULT NULL
) returns int as $$ select 1 $$ language sql;
SELECT pg_temp.trocar('public.y(uuid, integer)', '${de}', '_b integer DEFAULT NULL::integer, _c jsonb DEFAULT NULL::jsonb)');`;
      const com = (de: string) =>
        aplicarEventos("public.y", new Map(), eventosDaMigracao(sql(de), "public.y"));
      expect([...com("_b integer DEFAULT NULL::integer)").keys()]).toEqual([
        "uuid,integer",
        "uuid,integer,jsonb",
      ]);
      expect(() => com("_z integer DEFAULT NULL::integer)")).toThrow("trecho não encontrado");
      // no corpo não vale: o banco compara com o texto exato
      const noCorpo = `create function public.y() returns int as $$ select f(1 ) $$ language sql;
SELECT pg_temp.trocar('public.y()', 'f(1)', 'f(2)');`;
      expect(() =>
        aplicarEventos("public.y", new Map(), eventosDaMigracao(noCorpo, "public.y")),
      ).toThrow("trecho não encontrado");
    });

    it("trocar_retorno apaga e cria com o retorno novo; o trocar comum segue recusando", () => {
      const sql = (como: string) => `create function public.y() returns table (
  a int
) as $$ select 1 $$ language sql;
SELECT pg_temp.${como}('public.y()', 'a int)', 'a int, b int)');
SELECT pg_temp.trocar('public.y()', 'select 1', 'select 1, 2');`;
      const com = (como: string) =>
        aplicarEventos("public.y", new Map(), eventosDaMigracao(sql(como), "public.y"));
      expect(com("trocar_retorno").get("")).toContain("a int, b int) as $$ select 1, 2 $$");
      expect(() => com("trocar")).toThrow("sem DROP");
    });

    it.each([
      ["public.brizu_vender_pacote", "_formas jsonb"],
      ["public.brizu_meus_pacotes", "devolvido_cents bigint"],
      ["public.concluir_pedido_de_exclusao", "_cancelar_horarios boolean"],
      ["public.brizu_devolucoes_que_falharam", "precisa_voltar boolean"],
    ])("remonta %s, que mudou de assinatura ou de retorno por trecho", (nome, novo) => {
      expect(funcao(nome).match(/create\s+(?:or\s+replace\s+)?function/gi)).toHaveLength(1);
      expect(funcao(nome)).toContain(novo);
    });

    it("trecho que muda os parâmetros cria outra sobrecarga; a antiga só sai com o DROP", () => {
      const sql = `${cria}
SELECT pg_temp.trocar('public.x_teste(uuid)', '(_a uuid)', '(_a uuid, _c boolean DEFAULT false)');
SELECT pg_temp.trocar('public.x_teste(uuid, boolean)', 'select 1', 'select 4');`;
      expect(vigente(sql).get("uuid")).toContain("$$ select 1 $$");
      const v = vigente(`${sql}\nDROP FUNCTION public.x_teste(uuid);`);
      expect([...v.keys()].sort()).toEqual(["uuid,boolean", "uuid,timestamptz"]);
      expect(v.get("uuid,boolean")).toContain("$$ select 4 $$");
    });

    it("OUT não faz sobrecarga, e trocar o que a função devolve é erro, como no banco", () => {
      const f = `create function public.x_teste(_a uuid, out _b text) language sql as $$ select 'x' $$;`;
      const troca = (base: string, de: string, para: string) =>
        vigente(
          `${base}\nSELECT pg_temp.trocar('public.x_teste(uuid)', $d$${de}$d$, $d$${para}$d$);`,
        );
      expect([...vigente(f).keys()]).toEqual(["uuid"]);
      expect(troca(f, "select 'x'", "select 'z'").get("uuid")).toContain("select 'z'");
      expect(() => troca(f, "out _b text", "out _b bigint")).toThrow("sem DROP");
      expect(() => troca(cria, "returns int", "returns text")).toThrow("sem DROP");
    });

    it("com a guarda de reaplicar, troca do mesmo jeito", () => {
      const v = vigente(`${cria}
SELECT pg_temp.trocar('public.x_teste(uuid)', 'select 1', 'select 1 + marca')
 WHERE strpos(pg_get_functiondef('public.x_teste(uuid)'::regprocedure), $m$marca$m$) = 0;`);
      expect(v.get("uuid")).toContain("$$ select 1 + marca $$");
    });

    it.each([
      "SELECT pg_temp.trocar('public.x_teste(uuid)', 'select 1', 'z') WHERE strpos(pg_get_functiondef('public.x_teste(uuid)'::regprocedure), 'outra') = 0;",
      "SELECT pg_temp.trocar('public.x_teste(uuid)', 'select 1', 'z') WHERE strpos(pg_get_functiondef('public.y()'::regprocedure), 'z') = 0;",
      "SELECT pg_temp.trocar('public.x_teste(uuid)', 'select 1', 'z') WHERE false;",
      "SELECT pg_temp.trocar('public.x_teste(uuid)'::regprocedure, 'select 1', 'z');",
      "PERFORM pg_temp.trocar('public.x_teste(uuid)', 'select 1', 'z');",
      "SELECT pg_temp.trocar('public.x_teste(uuid)', 'select' || ' 1', 'z');",
      "SELECT pg_temp.trocar('public.x_teste(uuid)', 'select 1', 'z', _vezes => 1);",
      "SELECT pg_temp . trocar('public.x_teste(uuid)', 'select 1', 'z');",
      `SELECT "pg_temp".trocar('public.x_teste(uuid)', 'select 1', 'z');`,
      "/* SELECT pg_temp.trocar('public.x_teste(uuid)', 'select 1', 'z'); */",
      "EXECUTE $q$SELECT pg_temp.trocar('public.x_teste(uuid)', 'select 1', 'z')$q$;",
    ])("forma que o leitor não entende é erro, nunca ignorada: %s", (chamada) => {
      expect(() => vigente(`${cria}\n${chamada}`)).toThrow("pg_temp.trocar em forma não lida");
    });

    it("criar, apagar e comentar pg_temp.trocar não é chamada", () => {
      const sql = `CREATE FUNCTION pg_temp.trocar(_f regprocedure) RETURNS void LANGUAGE sql AS $$ select $$;
${cria}
-- pg_temp.trocar('x')
DROP FUNCTION pg_temp.trocar(regprocedure);`;
      expect(vigente(sql).get("uuid")).toContain("select 1");
    });

    it("a 003311 muda brizu_reservar_estorno sem recriar a função", () => {
      expect(funcao("public.brizu_reservar_estorno")).toContain("REFUND_TRANSFER_PENDING");
    });
  });
});
