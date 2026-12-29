/**
 * R64 (20261124003410): quem está em atraso dentro do período pago, ou com plano concedido, tem o plano valendo. Decidir
 * por `plan_status = 'active'` tira essa pessoa do ar. A regra é private.brizu_plano_acesso: na vitrine e na reserva,
 * private.brizu_atende_online; por recurso, private.brizu_recurso_liberado. O banco em vigor é conferido em
 * tests/sql/vitrine-segue-a-regra-do-plano.sql.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRACOES, migracao } from "../support/schema-brizu";

const NO_APP = /plan_status"?\s*(?:===|!==|==|!=|,)\s*["']active["']/g;
const NO_BANCO =
  /plan_status\)?\s*(?:=|<>|!=|is\s+(?:not\s+)?distinct\s+from)\s*'+active'+|'+active'+(?:::text)?\s*(?:=|<>|!=)\s*(?:\w+\.)?plan_status/gi;
/** Os comentários podem citar o defeito antigo. */
const semComentarios = (sql: string) => sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, "");

/** O que fica, e por quê: nenhum decide o que o cliente ou a equipe do estabelecimento pode fazer. */
const FICAM: Record<string, string> = {
  "src/components/trial-banner.tsx": "comentário que conta o defeito antigo",
  "src/lib/plataforma/billing-override.functions.ts": "painel da plataforma: situação da cobrança",
  "src/lib/plataforma/platform-centers.functions.ts": "painel da plataforma: lista de atenção",
  "src/routes/_authenticated/platform.licenses.tsx": "painel da plataforma: cor do selo",
  "src/routes/api/public/diag/billing.ts": "diagnóstico da cobrança: contagem",
  "src/routes/api/public/hooks/billing-reconcile.ts":
    "rotina que marca o atraso: procura quem ainda consta como em dia e venceu",
};

const FICAM_NO_BANCO: Record<string, string> = {
  "20261124003592_brizu_numeros_da_plataforma.sql":
    "painel da plataforma: conta por situação da cobrança, não decide acesso",
};

const arquivos = readdirSync("src", { recursive: true, encoding: "utf8" })
  .map((f) => join("src", f).replaceAll("\\", "/"))
  .filter((f) => /\.tsx?$/.test(f) && f !== "src/integrations/supabase/types.ts");

describe("plan_status = 'active' escrito à mão", () => {
  it("no app, só onde a lista permite, e a lista não tem sobra", () => {
    const achados = arquivos.filter((f) => readFileSync(f, "utf8").match(NO_APP));
    expect(achados.sort()).toEqual(Object.keys(FICAM).sort());
  });

  it("nenhuma migração depois da 3410 traz de volta", () => {
    const depois = MIGRACOES.filter((m) => m > "20261124003411");
    const voltaram = depois.filter((m) => semComentarios(migracao(m)).match(NO_BANCO));
    expect(voltaram).toEqual(Object.keys(FICAM_NO_BANCO));
  });

  it("a conferência acusa cada forma de escrever", () => {
    for (const t of [
      's.plan_status === "active"',
      'shop?.plan_status !== "active"',
      '.eq("plan_status", "active")',
    ])
      expect(t.match(NO_APP), t).not.toBeNull();
    for (const t of [
      "AND s.plan_status = 'active'",
      "(shop.plan_status = 'active'::text)",
      "x.plan_status IS DISTINCT FROM 'active'",
      "v_plan_status <> 'active'",
      "'active' = s.plan_status",
    ])
      expect(t.match(NO_BANCO), t).not.toBeNull();
    expect("plan_status IN ('active', 'trialing')".match(NO_BANCO)).toBeNull();
  });
});
