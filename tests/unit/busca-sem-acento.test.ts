import { describe, expect, it } from "vitest";

import { funcao, migracao } from "../support/schema-brizu";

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
      expect(b).toContain(
        "private.brizu_normalizar_busca(profile.services::text) LIKE '%' || args.service || '%'",
      );
      // texto livre normalizado dos dois lados
      expect(b).toContain(
        "private.brizu_normalizar_busca(left(coalesce(_query, ''), 120)) AS query",
      );
      expect(b).toMatch(/coalesce\(private\.brizu_normalizar_busca\(\s*coalesce\(profile\.name/);
      // as colunas de busca não saem na resposta
      expect(b).toContain("to_jsonb(paged) - 'cidade_busca' - 'bairro_busca'");
    }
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
    // lock forte da reescrita: dentro de transação, com prazo para obter o lock e prazo por comando
    // (a reescrita segura o ACCESS EXCLUSIVE inteira; lock_timeout só limita a espera)
    expect(sql).toMatch(
      /^BEGIN;\n(?:--.*\n)*SET LOCAL lock_timeout = '5s';\nSET LOCAL statement_timeout = '60s';$/m,
    );
    // A migração INTEIRA é uma transação só, com os prazos logo no começo; as reescritas são exatamente as
    // previstas. Só contam comandos de verdade: comentários e strings ficam de fora.
    const codigo = soComandos(sql);
    // os primeiros comandos de verdade são BEGIN e os dois prazos; os valores são lidos no texto original,
    // na mesma posição (soComandos preserva posições e esvazia o miolo das strings)
    const inicio =
      /^\s*BEGIN\s*;\s*SET\s+LOCAL\s+lock_timeout\s*=\s*'\s*'\s*;\s*SET\s+LOCAL\s+statement_timeout\s*=\s*'\s*'\s*;/i.exec(
        codigo,
      );
    expect(inicio).not.toBeNull();
    expect(sql.slice(0, inicio?.[0].length)).toMatch(
      /lock_timeout\s*=\s*'5s'\s*;\s*SET\s+LOCAL\s+statement_timeout\s*=\s*'60s'\s*;$/i,
    );
    expect(codigo.trimEnd()).toMatch(/COMMIT\s*;$/i);
    expect([...codigo.matchAll(/^\s*BEGIN\s*;/gim)]).toHaveLength(1);
    expect([...codigo.matchAll(/^\s*COMMIT\s*;/gim)]).toHaveLength(1);
    expect([...codigo.matchAll(/\balter\s+table\b/gi)]).toHaveLength(2);
    expect([...codigo.matchAll(/\badd\s+column\b/gi)]).toHaveLength(3);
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
    expect(sql.trimEnd().endsWith("COMMIT;")).toBe(true);
  });
});

// Deixa visíveis só os comandos, seguindo as regras léxicas do PostgreSQL. Viram espaços (quebras de linha e
// posições ficam, para comparar com o texto original):
// - comentários: -- até o fim da linha, e /* */ ANINHÁVEIS (contados até a profundidade zerar);
// - o miolo das strings: '...' ('' é aspa), E'...' (barra invertida escapa) e dollar-quoted $tag$...$tag$,
//   inclusive corpos de função.
// Identificadores entre aspas duplas ("a--b") passam inteiros: não abrem comentário nem string.
function soComandos(texto: string): string {
  const branco = (trecho: string) => trecho.replace(/[^\n]/g, " ");
  let saida = "";
  let i = 0;
  while (i < texto.length) {
    const c = texto[i];
    const dolar = c === "$" ? /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(texto.slice(i)) : null;
    const escape =
      (c === "E" || c === "e") && texto[i + 1] === "'" && !/[A-Za-z0-9_]/.test(texto[i - 1] ?? "");
    if (dolar) {
      const fim = texto.indexOf(dolar[0], i + dolar[0].length);
      const ate = fim === -1 ? texto.length : fim + dolar[0].length;
      saida += branco(texto.slice(i, ate));
      i = ate;
    } else if (c === "'" || escape) {
      const abre = escape ? i + 1 : i;
      let fim = abre + 1;
      while (fim < texto.length) {
        if (escape && texto[fim] === "\\") fim += 2;
        else if (texto[fim] === "'" && texto[fim + 1] === "'") fim += 2;
        else if (texto[fim] === "'") break;
        else fim += 1;
      }
      saida +=
        texto.slice(i, abre + 1) +
        branco(texto.slice(abre + 1, fim)) +
        (fim < texto.length ? "'" : "");
      i = fim + 1;
    } else if (c === '"') {
      const fim = texto.indexOf('"', i + 1);
      const ate = fim === -1 ? texto.length : fim + 1;
      saida += texto.slice(i, ate);
      i = ate;
    } else if (c === "-" && texto[i + 1] === "-") {
      const fim = texto.indexOf("\n", i);
      const ate = fim === -1 ? texto.length : fim;
      saida += branco(texto.slice(i, ate));
      i = ate;
    } else if (c === "/" && texto[i + 1] === "*") {
      let fim = i + 2;
      let profundidade = 1;
      while (fim < texto.length && profundidade > 0) {
        if (texto[fim] === "/" && texto[fim + 1] === "*") {
          profundidade += 1;
          fim += 2;
        } else if (texto[fim] === "*" && texto[fim + 1] === "/") {
          profundidade -= 1;
          fim += 2;
        } else fim += 1;
      }
      saida += branco(texto.slice(i, fim));
      i = fim;
    } else {
      saida += c;
      i += 1;
    }
  }
  return saida;
}
