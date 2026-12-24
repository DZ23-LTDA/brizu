import { describe, expect, it } from "vitest";

import { definicao, funcao, MIGRACOES, migracao } from "../support/schema-brizu";
import { problemasDeTransacaoUnica, soComandos } from "../support/sql-sem-comentarios";

// 20261124003150: a prontidão gravada (private.brizu_prontidao_loja). Confere o texto VIGENTE: as três
// leituras usam a mesma expressão (linha só antes do prazo, senão a função), toda tabela que a regra lê
// tem gatilho, e uma migração futura que mude a regra invalida as linhas na mesma migração.
const ARQUIVO = "20261124003150_brizu_prontidao_gravada_e_cursor.sql";
const sql = migracao(ARQUIVO);
const comandos = soComandos(sql);

/** A expressão de leitura, sem depender de espaços nem do apelido da loja. */
const LEITURA =
  /CASE WHEN \(?pr\.reavaliar_em > (?:pg_catalog\.)?now\(\)\)? THEN pr\.pronta ELSE public\.dz23_shop_ready_for_booking\((s|shop)\.id\) END/g;
// o corpo das funções fica (soComandos apagaria o miolo dos dollar-quotes): só sai o comentário de linha
const semComentarios = (t: string) => t.replace(/--[^\n]*/g, "");
const compacta = (t: string) => semComentarios(t).replace(/\s+/g, " ");

/** Funções cujo texto decide a prontidão: mudar qualquer uma muda o que a linha gravada guarda. */
const REGRA = [
  "public.dz23_shop_ready_for_booking",
  "public.shop_ready_for_bookings",
  "private.brizu_plano_acesso",
  "private.brizu_recurso_liberado",
  "public.get_effective_plan",
  "public.dz23_vertical_for_business_type",
];

describe("prontidão gravada (3150)", () => {
  it("é uma transação só, com os dois prazos, sem reescrever tabela", () => {
    expect(
      problemasDeTransacaoUnica(sql, {
        lockTimeout: "5s",
        statementTimeout: "180s",
        alterTable: 1, // só o ENABLE ROW LEVEL SECURITY da tabela nova
        addColumn: 0,
      }),
    ).toEqual([]);
  });

  it("a view do catálogo (as duas pontas), marketplace_shops e a conferência do dia leem igual", () => {
    const catalogo = compacta(
      definicao("CREATE VIEW dz23_public_projection.barber_catalog_profiles WITH"),
    );
    expect([...catalogo.matchAll(LEITURA)]).toHaveLength(2);
    // nenhuma chamada solta da função (fora da expressão) sobrou na view
    expect(catalogo.match(/dz23_shop_ready_for_booking/g)).toHaveLength(2);
    expect(catalogo).toContain("(s.bookings_enabled = true)");
    const vitrine = compacta(
      definicao("CREATE VIEW dz23_public_projection.marketplace_shops WITH"),
    );
    expect([...vitrine.matchAll(LEITURA)]).toHaveLength(1);
    expect(vitrine.match(/dz23_shop_ready_for_booking/g)).toHaveLength(1);
    const dia = compacta(funcao("public.brizu_catalogo_atende_no_dia"));
    expect([...dia.matchAll(LEITURA)]).toHaveLength(1);
    expect(dia.match(/dz23_shop_ready_for_booking/g)).toHaveLength(1);
    for (const texto of [catalogo, vitrine, dia]) {
      expect(texto).toMatch(
        /LEFT JOIN private\.brizu_prontidao_loja (AS )?pr ON \(*pr\.shop_id = /,
      );
    }
  });

  it("toda tabela que a regra lê tem gatilho (as quatro operações)", () => {
    const lidas = new Set<string>();
    for (const nome of REGRA) {
      for (const m of compacta(funcao(nome)).matchAll(/\bpublic\.([a-z_]+)\b(?!\s*\()/g)) {
        lidas.add(m[1]!);
      }
    }
    expect([...lidas].sort()).toEqual(
      [
        "business_hours",
        "plan_entitlements",
        "professional_services",
        "professionals",
        "services",
        "shops",
        "subscription_overrides",
      ].sort(),
    );
    const gatilho = (tabela: string, evento: string) =>
      new RegExp(
        `CREATE TRIGGER zz_prontidao_\\w+ AFTER ${evento} ON public\\.${tabela}\\b[^;]*FOR EACH STATEMENT`,
        "i",
      ).test(comandos);
    expect(gatilho("shops", "INSERT")).toBe(true);
    expect(gatilho("shops", "UPDATE")).toBe(true);
    for (const t of [
      "services",
      "professionals",
      "professional_services",
      "business_hours",
      "subscription_overrides",
      "plan_entitlements",
    ]) {
      for (const evento of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"])
        expect(gatilho(t, evento), `${t} ${evento}`).toBe(true);
    }
    // a exclusão da loja leva a linha junto
    expect(comandos).toMatch(/REFERENCES public\.shops \(id\) ON DELETE CASCADE/);
  });

  it("o gatilho de shops recalcula pelas colunas que a regra lê", () => {
    const corpo = compacta(funcao("private.brizu_prontidao_apos_mudar_loja"));
    for (const coluna of [
      "name",
      "slug",
      "address",
      "city",
      "plan",
      "plan_status",
      "plan_expires_at",
      "trial_ends_at",
      "bookings_enabled",
      "marketplace_visible",
      "business_type",
    ]) {
      expect(corpo).toContain(`n.${coluna}`);
      expect(corpo).toContain(`v.${coluna}`);
    }
  });

  it("o recálculo trava a linha antes de calcular, e só a rotina pula linha travada", () => {
    const recalcular = compacta(funcao("private.brizu_recalcular_prontidao"));
    expect(recalcular).toMatch(
      /ORDER BY pr\.shop_id FOR UPDATE LOOP PERFORM private\.brizu_prontidao_gravar/,
    );
    expect(recalcular).not.toMatch(/SKIP LOCKED/);
    const rotina = compacta(funcao("public.brizu_reavaliar_prontidao"));
    expect(rotina).toMatch(/FOR UPDATE SKIP LOCKED LOOP PERFORM private\.brizu_prontidao_gravar/);
  });

  it("migração que mudar a regra depois da 3150 invalida as linhas na mesma migração", () => {
    const depois = MIGRACOES.filter((m) => m > ARQUIVO);
    for (const m of depois) {
      const texto = semComentarios(migracao(m));
      const muda = REGRA.some((nome) =>
        new RegExp(
          `create\\s+(or\\s+replace\\s+)?function\\s+${nome.replace(".", "\\.")}\\s*\\(`,
          "i",
        ).test(texto),
      );
      if (muda) {
        expect(texto, `${m} muda a regra da prontidão sem invalidar as linhas`).toMatch(
          /private\.brizu_invalidar_prontidao\(\)/,
        );
      }
    }
  });
});
