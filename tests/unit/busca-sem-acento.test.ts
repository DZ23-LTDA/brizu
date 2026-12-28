import { describe, expect, it } from "vitest";

import { funcao, migracao } from "../support/schema-brizu";
import { problemasDeTransacaoUnica, soComandos } from "../support/sql-sem-comentarios";

// 20261124003115: a busca da vitrine sem acento nem caixa. Confere o texto VIGENTE das funções (uma
// migração futura que volte ao ILIKE na cidade, ou esqueça o normalizador, faz o teste falhar).
const sql = migracao("20261124003115_brizu_busca_sem_acento.sql");
const normalizador = funcao("private.brizu_normalizar_busca");
const buscas = [
  funcao("public.search_barber_catalog"),
  funcao("public.search_barber_catalog_nearby"),
];
const dia = funcao("public.brizu_catalogo_atende_no_dia");

/** O mesmo translate da função, em JS: a tabela de acentos tem de ter os dois lados do mesmo tamanho. */
function tabelaDeAcentos(): [string, string] {
  const m = normalizador.match(/translate\(_texto,\s*'([^']+)',\s*'([^']+)'\)/);
  if (!m) throw new Error("translate do normalizador não encontrado");
  return [m[1]!, m[2]!];
}

describe("busca da vitrine sem acento nem caixa (3115)", () => {
  it("o normalizador é IMMUTABLE, sem LEAKPROOF nem SECURITY DEFINER, e troca acento antes do lower", () => {
    expect(normalizador).toMatch(/LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT/);
    expect(normalizador).not.toMatch(/LEAKPROOF|SECURITY DEFINER/);
    // maiúsculas acentuadas também: sob collation C o lower não as converte
    expect(normalizador).toMatch(/lower\(translate\(_texto,/);
    const [de, para] = tabelaDeAcentos();
    expect([...de]).toHaveLength([...para].length);
    for (const letra of "ÁÀÂÃÉÊÍÓÔÕÚÜÇáàâãéêíóôõúüç") expect(de).toContain(letra);
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION private.brizu_normalizar_busca(text) TO anon, authenticated, service_role;",
    );
  });

  it("a tabela leva cada letra acentuada à letra sem acento", () => {
    const [de, para] = tabelaDeAcentos();
    const mapa = new Map([...de].map((c, i) => [c, [...para][i]!]));
    const tirar = (t: string) =>
      [...t]
        .map((c) => mapa.get(c) ?? c)
        .join("")
        .toLowerCase();
    expect(tirar("São Sebastião")).toBe("sao sebastiao");
    expect(tirar("CEILÂNDIA")).toBe("ceilandia");
    expect(tirar("Açaí Degradê")).toBe("acai degrade");
    // cada par confere com a decomposição Unicode (ø não se decompõe: é "o" por escolha)
    for (const [c, s] of mapa) {
      if (c === "ø" || c === "Ø") continue;
      expect(c.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()).toBe(s.toLowerCase());
    }
  });

  it("as duas buscas comparam cidade e bairro por igualdade com as colunas geradas, sem ILIKE", () => {
    for (const b of buscas) {
      expect(b).toContain(
        "v_cidade := private.brizu_normalizar_busca(left(coalesce(_city, ''), 100));",
      );
      expect(b).toContain("AND (v_cidade IS NULL OR profile.cidade_busca = v_cidade)");
      expect(b).toContain("AND (v_bairro IS NULL OR profile.bairro_busca = v_bairro)");
      expect(b).not.toMatch(/profile\.(city|neighborhood) ILIKE/);
      expect(b).not.toMatch(/services::text ILIKE/);
      // texto livre e serviço normalizados dos dois lados: aqui o que se pede, no texto gravado (3512) o que se acha
      expect(b).toContain("private.brizu_normalizar_busca(left(coalesce(_query, ''), 120))");
      expect(b).toContain(
        "v_servico text := private.brizu_normalizar_busca(left(coalesce(_service, ''), 100));",
      );
      expect(b).toContain("private.brizu_buscar_no_texto(v_consulta, v_servico)");
      // as colunas de busca não saem na resposta
      expect(b).toMatch(/to_jsonb\(profile\)\s*-\s*ARRAY\['cidade_busca', 'bairro_busca'/);
    }
    const gravado = funcao("private.brizu_refazer_texto_da_busca");
    expect(gravado).toMatch(/coalesce\(private\.brizu_normalizar_busca\(\s*coalesce\(p\.name/);
    expect(gravado).toContain("private.brizu_normalizar_busca(p.services::text)");
  });

  it("a conferência do dia compara o serviço sem acento", () => {
    expect(dia).toContain(
      "OR private.brizu_normalizar_busca(sv.name)\n                    LIKE '%' || private.brizu_normalizar_busca(_servico) || '%'",
    );
    expect(dia).not.toMatch(/sv\.name ILIKE/);
  });

  it("as colunas geradas vêm de city e neighborhood, com a mesma origem da view", () => {
    expect(sql).toContain(
      "ADD COLUMN cidade_busca text GENERATED ALWAYS AS (private.brizu_normalizar_busca(city)) STORED",
    );
    expect(sql).toContain(
      "ADD COLUMN bairro_busca text GENERATED ALWAYS AS (private.brizu_normalizar_busca(neighborhood)) STORED",
    );
    // a view: cidade da MESMA fonte da city (a loja quando ela tem city); bairro só do pré-cadastro
    expect(sql).toContain("COALESCE(s.city, p.city) AS city,");
    expect(sql).toContain(
      "        CASE\n            WHEN (s.city IS NOT NULL) THEN s.cidade_busca\n            ELSE p.cidade_busca\n        END AS cidade_busca,\n    p.bairro_busca\n",
    );
    expect(sql).toContain("NULL::text AS neighborhood,");
    expect(sql).toContain("    s.cidade_busca,\n    NULL::text AS bairro_busca\n");
    // lock forte da reescrita (o ACCESS EXCLUSIVE dura a reescrita inteira): a migração é UMA transação,
    // com lock_timeout e statement_timeout logo depois do BEGIN, e só as reescritas previstas
    expect(
      problemasDeTransacaoUnica(sql, {
        lockTimeout: "5s",
        statementTimeout: "60s",
        alterTable: 2,
        addColumn: 3,
      }),
    ).toEqual([]);
    // cada coluna gerada na tabela certa (só comandos de verdade, sem comentários nem strings)
    const codigo = soComandos(sql);
    const gerada = (coluna: string, origem: string) =>
      `add\\s+column\\s+${coluna}\\s+text\\s+generated\\s+always\\s+as\\s*\\(\\s*private\\.brizu_normalizar_busca\\s*\\(\\s*${origem}\\s*\\)\\s*\\)\\s+stored`;
    expect(codigo).toMatch(
      new RegExp(`alter\\s+table\\s+public\\.shops\\s+${gerada("cidade_busca", "city")}\\s*;`, "i"),
    );
    expect(codigo).toMatch(
      new RegExp(
        `alter\\s+table\\s+public\\.pre_registered_businesses\\s+${gerada("cidade_busca", "city")}\\s*,\\s*${gerada("bairro_busca", "neighborhood")}\\s*;`,
        "i",
      ),
    );
  });
});
