import { describe, expect, it } from "vitest";

import { RAMO_IDS } from "@/lib/loja/ramos";
import { funcao, migracao } from "../support/schema-brizu";

const sql = migracao("20261124000700_brizu_busca_por_ramo.sql");
// o texto de busca VIGENTE (a última recriação; hoje a 20261124003095, R56): um ramo novo só no app ou só
// numa migração futura faz o teste falhar
const textoDosRamos = funcao("public.brizu_ramos_texto");

describe("busca da vitrine pelo ramo da empresa", () => {
  it("todo ramo do app tem palavras de busca no banco", () => {
    const comSinonimos = [...textoDosRamos.matchAll(/WHEN '([a-z]+)' THEN '/g)].map((m) => m[1]);
    expect(comSinonimos.sort()).toEqual([...RAMO_IDS].sort());
  });

  it("pilates e personal levam à academia, yoga e crossfit não (R56); manicure às unhas", () => {
    const academia = textoDosRamos.match(/WHEN 'academia' THEN '([^']+)'/)![1];
    expect(academia).toBe("academia pilates personal trainer");
    expect(textoDosRamos.match(/WHEN 'nails' THEN '([^']+)'/)![1]).toMatch(/\bmanicure\b/);
    expect(textoDosRamos).not.toMatch(/WHEN '(aulas|cursos)'/);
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
