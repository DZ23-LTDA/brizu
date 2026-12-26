import { describe, expect, it } from "vitest";

import {
  GRUPOS_RAMO,
  RAMO_IDS,
  RAMOS,
  nomesDosRamos,
  ramoPrincipal,
  ramosDaEmpresa,
} from "@/lib/loja/ramos";
import { MIGRACOES, funcao, migracao, permissoes } from "../support/schema-brizu";

const migracaoRamos = migracao("20261124000400_brizu_ramos.sql");

/**
 * A regra shops_ramos_validos VIGENTE: a da última migração que a recria (hoje a 20261124003095, R56).
 * Uma migração futura que mude a lista passa a ser a conferida, e um ramo novo só no app ou só no banco
 * faz o teste falhar.
 */
function regraDeRamosVigente(): { arquivo: string; regra: string } {
  const marca = "ADD CONSTRAINT shops_ramos_validos CHECK (";
  const arquivo = MIGRACOES.filter((m) => migracao(m).includes(marca)).at(-1);
  if (!arquivo) throw new Error("nenhuma migração cria a regra shops_ramos_validos");
  const texto = migracao(arquivo);
  const inicio = texto.lastIndexOf(marca);
  return { arquivo, regra: texto.slice(inicio, texto.indexOf(");", inicio)) };
}

describe("Brizu: ramos de atividade", () => {
  it("app e banco aceitam exatamente a mesma lista de ramos", () => {
    const { arquivo, regra } = regraDeRamosVigente();
    // o R56 tirou aulas e cursos: a regra vigente não pode ser mais antiga que a 20261124003095
    expect(arquivo >= "20261124003095").toBe(true);
    const bloco = regra.match(/ramos <@ ARRAY\[([\s\S]*?)\]::text\[\]/);
    expect(bloco).not.toBeNull();
    const doBanco = [...bloco![1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
    expect(doBanco).toEqual([...RAMO_IDS]);
    expect(regra).toContain(`cardinality(ramos) BETWEEN 1 AND ${RAMO_IDS.length}`);
  });

  it("todo ramo tem nome, grupo existente e aparece uma vez", () => {
    expect(RAMOS.map((r) => r.id).sort()).toEqual([...RAMO_IDS].sort());
    expect(new Set(RAMOS.map((r) => r.id)).size).toBe(RAMO_IDS.length);
    const grupos = new Set(GRUPOS_RAMO.map((g) => g.id));
    for (const ramo of RAMOS) {
      expect(ramo.nome.length).toBeGreaterThan(2);
      expect(grupos.has(ramo.grupo)).toBe(true);
    }
    // os ramos de corpo que o Brizu cobre (sem turma nem curso)
    expect(RAMO_IDS).toEqual(expect.arrayContaining(["academia", "holistico"]));
  });

  it("lê os ramos da empresa sem repetir, ignorando lixo, com o principal primeiro", () => {
    expect(ramosDaEmpresa(["salao", "nails", "salao", "padaria", null]).map((r) => r.id)).toEqual([
      "salao",
      "nails",
    ]);
    expect(ramoPrincipal(["academia", "massagem"])?.lugar).toBe("a academia");
    expect(ramoPrincipal([])).toBeNull();
    expect(nomesDosRamos(["salao", "nails", "academia"])).toBe(
      "Salão · Unhas · Pilates e personal",
    );
  });

  it("criação da empresa: só usuário logado e verificado, já com os ramos", () => {
    const cria = migracaoRamos.slice(
      migracaoRamos.indexOf("CREATE OR REPLACE FUNCTION public.brizu_criar_empresa"),
    );
    expect(cria).toContain("SECURITY DEFINER");
    expect(cria).toContain("verified identity required");
    expect(cria).toContain("private.create_shop_with_owner(_name, _slug, _phone)");
    expect(permissoes("FUNCTION public.brizu_criar_empresa(text, text, text[], text)")).toEqual([
      "REVOKE ALL ON FUNCTION public.brizu_criar_empresa(text, text, text[], text) FROM PUBLIC, anon;",
      "GRANT EXECUTE ON FUNCTION public.brizu_criar_empresa(text, text, text[], text) TO authenticated, service_role;",
    ]);
  });

  it("toda empresa nova roda no motor do app e o motor Beleza sai do navegador", () => {
    expect(migracaoRamos).toContain("CHECK (business_type = 'barbearia');");
    expect(migracaoRamos).not.toContain("NOT VALID");
    // lojas antigas do motor Beleza são convertidas antes da trava (senão ficariam travadas)
    expect(
      migracaoRamos.indexOf("WHERE antiga.business_type IN ('salao', 'estetica')"),
    ).toBeLessThan(migracaoRamos.indexOf("ADD CONSTRAINT shops_motor_brizu"));
    expect(migracaoRamos).toContain(
      "REVOKE ALL ON FUNCTION public.create_beauty_shop_with_owner(_name text, _slug text, _phone text)\n  FROM PUBLIC, anon, authenticated;",
    );
    // a criação privada que a função usa grava o motor 'barbearia'
    expect(funcao("private.create_shop_with_owner")).toContain("'barbearia',");
  });

  it("a vitrine pública ganha a coluna ramos sem perder as outras", () => {
    expect(migracaoRamos).toContain(
      "CREATE OR REPLACE VIEW dz23_public_projection.marketplace_shops",
    );
    expect(migracaoRamos).toContain("CREATE OR REPLACE VIEW public.marketplace_shops");
    expect(migracaoRamos.match(/seo_indexable,\n {4}ramos\n/g)).toHaveLength(2);
  });

  it("linha de controle que permite criar empresa num banco novo", () => {
    const trava = migracao("20261124000050_brizu_trava_de_profissionais.sql");
    expect(trava).toContain(
      "INSERT INTO private.professional_tenant_mutation_barrier (singleton, revision)",
    );
    expect(trava).toContain("ON CONFLICT (singleton) DO NOTHING");
  });
});

describe("Brizu: colunas de shops só pelo servidor (revisão do Codex)", () => {
  const trava = migracao("20261124000500_brizu_colunas_so_servidor.sql");

  it("o gatilho passa a barrar as 8 colunas que a dona conseguia alterar", () => {
    expect(trava).toContain("CREATE OR REPLACE FUNCTION public.guard_shop_privileged_columns()");
    for (const coluna of [
      "ai_plan",
      "ai_monthly_limit",
      "cashback_pct",
      "seo_indexable",
      "has_real_photos",
      "photo_status",
      "needs_owner_review",
      "active_whatsapp_provider",
    ]) {
      expect(trava).toContain(`OR NEW.${coluna} IS DISTINCT FROM OLD.${coluna}`);
    }
    // continua barrando as antigas (mesma função, só com colunas a mais)
    for (const coluna of [
      "owner_id",
      "plan",
      "plan_status",
      "trial_ends_at",
      "marketplace_premium",
    ]) {
      expect(trava).toContain(`OR NEW.${coluna} IS DISTINCT FROM OLD.${coluna}`);
    }
    // a dona ainda liga/desliga a agenda e edita o link
    expect(trava).not.toContain("NEW.bookings_enabled IS DISTINCT");
    expect(trava).not.toContain("NEW.slug IS DISTINCT");
  });
});
