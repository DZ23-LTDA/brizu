import { describe, expect, it } from "vitest";

import { definicao, funcao, MIGRACOES, migracao } from "../support/schema-brizu";

// 20261124003512: o texto da busca fica gravado. Confere o que a prova em tests/sql não vê: uma migração futura que mude o que
// entra no texto tem de refazê-lo, e as buscas não voltam a montar o catálogo inteiro.
const ARQUIVO = "20261124003512_brizu_busca_por_texto_gravado.sql";
const compacta = (t: string) => t.replace(/--[^\n]*/g, "").replace(/\s+/g, " ");

describe("texto gravado da busca (3512)", () => {
  it("as duas buscas filtram pelo texto gravado e só montam a linha inteira da página", () => {
    for (const nome of ["public.search_barber_catalog", "public.search_barber_catalog_nearby"]) {
      const corpo = compacta(funcao(nome));
      expect(corpo, nome).toContain("private.brizu_buscar_no_texto(v_consulta, v_servico)");
      expect(corpo, nome).not.toMatch(/to_tsvector|profile\.services/);
      expect(corpo, nome).not.toMatch(/profile\.\*((?!FROM).)*FROM public\.barber_catalog/);
      expect(corpo, nome).toContain("profile.profile_id = ANY (v_ids[:v_tamanho])");
    }
  });

  it("migração que mudar o texto do catálogo refaz o texto gravado na mesma migração", () => {
    const mudam =
      /barber_catalog_profiles(_scoped)?'?::regclass|VIEW\s+dz23_public_projection\.barber_catalog_profiles|FUNCTION\s+(private\.brizu_normalizar_busca|public\.brizu_ramos_texto)\s*\(/i;
    const depois = MIGRACOES.filter((m) => m > ARQUIVO);
    for (const m of depois) {
      const texto = compacta(migracao(m));
      if (mudam.test(texto)) {
        expect(texto, `${m} muda o texto do catálogo sem refazer o da busca`).toContain(
          "private.brizu_refazer_texto_da_busca(",
        );
      }
    }
  });

  it("o gatilho do estabelecimento refaz por tudo o que a visão usa dele no texto e no filtro", () => {
    const corpo = compacta(funcao("private.brizu_busca_texto_apos_mudar"));
    const catalogo = compacta(
      definicao("CREATE VIEW dz23_public_projection.barber_catalog_profiles WITH"),
    );
    for (const c of [
      "name",
      "address",
      "city",
      "state",
      "ramos",
      "marketplace_visible",
      "claim_status",
      "business_type",
    ]) {
      expect(catalogo).toContain(`s.${c}`);
      expect(corpo).toContain(`n.${c}`);
      expect(corpo).toContain(`v.${c}`);
    }
  });
});
