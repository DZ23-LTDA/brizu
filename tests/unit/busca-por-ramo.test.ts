import { describe, expect, it } from "vitest";

import { RAMO_IDS } from "@/lib/loja/ramos";
import { migracao } from "../support/schema-brizu";

const sql = migracao("20261124000700_brizu_busca_por_ramo.sql");

describe("busca da vitrine pelo ramo da empresa", () => {
  it("todo ramo do app tem palavras de busca no banco", () => {
    const comSinonimos = [...sql.matchAll(/WHEN '([a-z]+)' THEN '/g)].map((m) => m[1]);
    expect(comSinonimos.sort()).toEqual([...RAMO_IDS].sort());
  });

  it("pilates e yoga levam à academia; manicure às unhas", () => {
    const academia = sql.match(/WHEN 'academia' THEN '([^']+)'/)![1];
    expect(academia).toMatch(/\bpilates\b/);
    expect(academia).toMatch(/\byoga\b/);
    expect(sql.match(/WHEN 'nails' THEN '([^']+)'/)![1]).toMatch(/\bmanicure\b/);
  });

  it("as duas buscas usam o texto do ramo e as três visões ganham a coluna no fim", () => {
    expect(sql.match(/public\.brizu_ramos_texto\(profile\.ramos\)/g)).toHaveLength(2);
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.search_barber_catalog(");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.search_barber_catalog_nearby(");
    expect(sql).toContain("    profile.website_url,\n    profile.ramos\n");
    expect(sql).toContain(
      "    website_url,\n    ramos\n   FROM dz23_public_projection.barber_catalog_profiles_scoped;",
    );
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.brizu_ramos_texto(text[]) TO anon");
  });
});
