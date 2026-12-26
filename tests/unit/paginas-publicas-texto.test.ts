import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/*
 * Texto das páginas públicas (decisões do orquestrador, 2026-12-09):
 *  - o H1 de /planos serve a todo ramo, nada de "corte";
 *  - o nome da loja aparece como foi cadastrado e os títulos de seção ficam no
 *    padrão de frase: nenhum título (h1/h2) da busca e da página da loja força
 *    maiúsculas por CSS (`uppercase`).
 */
const RAIZ = join(__dirname, "..", "..");
const fonte = (arquivo: string) => readFileSync(join(RAIZ, arquivo), "utf8");

/** classes de cada <h1>/<h2> do arquivo */
function classesDosTitulos(texto: string): string[] {
  return [...texto.matchAll(/<h[12]\b[^>]*?className=(?:"([^"]*)"|\{`([^`]*)`\})/g)].map(
    (m) => m[1] ?? m[2] ?? "",
  );
}

describe("texto das páginas públicas", () => {
  it("o H1 de /planos é multi-ramo", () => {
    const texto = fonte("src/routes/planos.tsx");
    // só o texto visível: sem os comentários JSX (que podem citar as frases), e
    // sem a quebra de linha do código-fonte, os <br> das quebras explícitas e os
    // {" "} no meio da frase; vale o texto corrido
    const visivel = (/<h1[\s\S]*?<\/h1>/.exec(texto)?.[0] ?? "")
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/<br[^>]*\/>/g, " ")
      .replace(/\{" "\}/g, " ")
      .replace(/\s+/g, " ");
    expect(visivel).toContain("O preço de um atendimento.");
    expect(visivel).toContain("O retorno de uma agenda cheia.");
    expect(visivel).not.toMatch(/corte|barb/i);
    // o título da aba também serve a todo ramo
    // o title do seoMeta (o da aba), não um title qualquer do arquivo
    const titulo = /seoMeta\(\{\s*title:\s*"([^"]*)"/.exec(texto)?.[1] ?? "";
    expect(titulo).toContain("salões, estética e bem-estar");
    expect(titulo).not.toMatch(/barb/i);
  });

  for (const arquivo of [
    "src/routes/$slug.tsx",
    "src/components/shop/secoes-da-loja.tsx",
    "src/components/catalog/barber-catalog.tsx",
    "src/components/catalog/lote-da-lista.tsx",
    "src/routes/index.tsx",
    "src/components/marketing/app-promo-section.tsx",
  ]) {
    it(`${arquivo}: nenhum título força maiúsculas`, () => {
      const titulos = classesDosTitulos(fonte(arquivo));
      expect(titulos.length, arquivo).toBeGreaterThan(0);
      for (const c of titulos) expect(c, arquivo).not.toMatch(/\buppercase\b/);
    });
  }

  it("o nome da loja no cabeçalho da vitrine aparece como foi cadastrado", () => {
    // o nome no cabeçalho é um <span>, fora do alcance do teste dos h1/h2 acima: em maiúsculas
    // forçadas ele disputava com o h1 da página, que é o mesmo nome
    const texto = fonte("src/components/vitrine/vitrine-isolada.tsx");
    const doNome = /<span className="([^"]*)">\s*\{loja\.nome\}/.exec(texto)?.[1];
    expect(doNome).toBeTruthy();
    expect(doNome).not.toMatch(/\buppercase\b/);
    expect(doNome).not.toMatch(/\btracking-/);
  });
});
