import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * 20261124003160: as funções do plano passam a PL/pgSQL com as MESMAS consultas. Aqui confere o texto das
 * três fontes (migração, rollback e a referência do teste de paridade); a resposta quem prova é
 * tests/sql/plano-em-plpgsql.sql, no banco.
 */
const ler = (caminho: string) => readFileSync(caminho, "utf8").replace(/\r\n/g, "\n");
const migracao = ler("supabase/migrations/20261124003160_brizu_plano_em_plpgsql.sql");
/** A última migração que mudou a regra do acesso. */
const regraDoAcesso = ler(
  "supabase/migrations/20261124003333_brizu_suspensao_e_concessao_da_plataforma.sql",
);
const rollback = ler("docs/deploy/rollback/20261124003160-desfaz-plano-em-plpgsql.sql");
const paridade = ler("tests/sql/plano-em-plpgsql.sql");

/** A assinatura e o corpo da função, com o texto exato. */
function funcao(sql: string, nome: string) {
  const achada = new RegExp(
    `CREATE OR REPLACE FUNCTION ${nome.replace(".", "\\.")}(\\([\\s\\S]*?)AS \\$\\$\\n([\\s\\S]*?)\\$\\$;`,
  ).exec(sql);
  if (!achada) throw new Error(`função ${nome} não encontrada`);
  return { cabeca: achada[1]!, corpo: achada[2]!.trim() };
}

describe("funções do plano em PL/pgSQL (3160)", () => {
  it.each(["public.get_effective_plan", "private.brizu_plano_acesso"])(
    "%s: a mesma consulta, com RETURN QUERY",
    (nome) => {
      const antes = funcao(rollback, nome);
      const agora = funcao(migracao, nome);
      expect(agora.cabeca).toBe(antes.cabeca.replace("LANGUAGE sql", "LANGUAGE plpgsql"));
      expect(agora.corpo).toBe(
        `#variable_conflict use_column\nBEGIN\n  RETURN QUERY\n  ${antes.corpo}\nEND;`,
      );
    },
  );

  it("private.brizu_recurso_liberado: a mesma expressão, com RETURN", () => {
    const antes = funcao(rollback, "private.brizu_recurso_liberado");
    const agora = funcao(migracao, "private.brizu_recurso_liberado");
    expect(agora.cabeca).toBe(antes.cabeca.replace("LANGUAGE sql", "LANGUAGE plpgsql"));
    expect(agora.corpo).toBe(`BEGIN\n  ${antes.corpo.replace(/^SELECT /, "RETURN ")}\nEND;`);
  });

  it("a referência do teste de paridade é a regra em vigor", () => {
    expect(funcao(paridade, "pg_temp.ref_effective_plan")).toEqual(
      funcao(rollback, "public.get_effective_plan"),
    );
    const acesso = funcao(regraDoAcesso, "private.brizu_plano_acesso");
    const referencia = funcao(paridade, "pg_temp.ref_plano_acesso");
    expect(referencia.cabeca).toBe(acesso.cabeca.replace("LANGUAGE plpgsql", "LANGUAGE sql"));
    expect(acesso.corpo).toBe(
      `#variable_conflict use_column\nBEGIN\n  RETURN QUERY\n  ${referencia.corpo.replace("pg_temp.ref_effective_plan(", "public.get_effective_plan(")}\nEND;`,
    );
  });
});
