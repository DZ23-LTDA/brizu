import { describe, expect, it } from "vitest";
import { CARENCIA_DIAS, TRIAL_DAYS } from "@/lib/billing/trial";
import { MIGRACOES, compacto, funcao, migracao } from "../support/schema-brizu";

/**
 * Prazos de cobrança com fonte única (correção 10 do diagnóstico): o TS
 * (`CARENCIA_DIAS`, `TRIAL_DAYS`) e o banco têm de dizer o mesmo. Antes o teste
 * lia o texto de UM arquivo de migração fixo — uma migração nova que mudasse o
 * prazo passava sem ninguém notar. Agora confere a definição VIGENTE de cada
 * função (a última que o banco aplica) e o último padrão de coluna gravado.
 */
const intervalos = (texto: string) =>
  [
    ...texto.matchAll(/interval\s*'(\d+) days?'/gi),
    ...texto.matchAll(/'(\d+) days?'\s*::\s*interval/gi),
  ].map((m) => Number(m[1]));

describe("prazos de cobrança: TS e banco iguais", () => {
  it("carência: o acesso do plano usa CARENCIA_DIAS em toda conta de atraso", () => {
    const acesso = funcao("private.brizu_plano_acesso");
    const dias = intervalos(acesso);
    expect(dias.length).toBeGreaterThan(0);
    expect(new Set(dias)).toEqual(new Set([CARENCIA_DIAS]));
  });

  it("teste grátis: a reivindicação da loja (as duas versões) usa TRIAL_DAYS", () => {
    for (const nome of [
      "public.redeem_pre_registration_claim",
      "public.redeem_pre_registration_claim_scoped",
    ]) {
      const dias = intervalos(funcao(nome));
      expect(dias.length, nome).toBeGreaterThan(0);
      expect(new Set(dias), nome).toEqual(new Set([TRIAL_DAYS]));
    }
  });

  it("teste grátis: o último padrão de shops.trial_ends_at gravado é TRIAL_DAYS", () => {
    // TODA alteração do padrão da coluna, em qualquer forma, na ordem das migrações:
    // a última tem de ser reconhecida (forma desconhecida ou DROP DEFAULT = falha)
    const alteracoes = MIGRACOES.map(migracao)
      .map(compacto)
      .flatMap((t) => [
        ...t.matchAll(/ALTER COLUMN trial_ends_at (SET DEFAULT [^;]*|DROP DEFAULT)/gi),
      ])
      .map((m) => m[1]);
    expect(alteracoes.length).toBeGreaterThan(0);
    const ultima = alteracoes[alteracoes.length - 1];
    const dias =
      /^SET DEFAULT \(?\s*now\(\) \+ (?:interval )?'(\d+) days?'(?:::interval)?\s*\)?\s*$/i.exec(
        ultima,
      );
    expect(dias, `padrão não reconhecido: ${ultima}`).not.toBeNull();
    expect(Number(dias![1])).toBe(TRIAL_DAYS);
  });
});
