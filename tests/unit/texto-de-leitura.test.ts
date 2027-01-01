import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/*
 * Texto corrido das páginas de leitura (hierarquia editorial, 2026-12-22).
 *
 * O post do blog e as páginas legais usavam a classe "prose", que não tem regra neste projeto
 * (o plugin de tipografia não está instalado): no post, que vem de Markdown sem classe nenhuma,
 * subtítulo, parágrafo e lista saíam do mesmo tamanho e colados. O estilo de leitura passou a
 * morar no utilitário texto-de-leitura, em src/styles.css.
 */
const RAIZ = join(__dirname, "..", "..");
const fonte = (arquivo: string) => readFileSync(join(RAIZ, arquivo), "utf8");

const PAGINAS = [
  "src/routes/blog.$slug.tsx",
  "src/routes/termos.tsx",
  "src/routes/politica.tsx",
  "src/routes/lgpd.tsx",
  "src/routes/excluir-conta.tsx",
];

describe("texto de leitura", () => {
  const css = fonte("src/styles.css");
  const regra = /@utility texto-de-leitura \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";

  it("o utilitário existe e dá forma ao que o Markdown produz", () => {
    expect(regra).not.toBe("");
    const bloco = (seletor: string) =>
      new RegExp(`& :where\\(${seletor}\\) \\{([^}]*)\\}`).exec(regra)?.[1] ?? "";
    // subtítulo maior e mais pesado que o corpo, com respiro acima maior que abaixo
    expect(bloco("h1, h2")).toMatch(/\bmt-10\b/);
    expect(bloco("h1, h2")).toMatch(/\bmb-3\b/);
    expect(bloco("h1, h2")).toMatch(/\btext-xl\b/);
    expect(bloco("h1, h2")).toMatch(/\bfont-semibold\b/);
    expect(bloco("h3")).toMatch(/\btext-lg\b/);
    // parágrafos e listas separados entre si
    expect(bloco("p, ul, ol, blockquote, pre")).toMatch(/\bmb-4\b/);
    // listas com marcador e recuo
    expect(bloco("ul")).toMatch(/\blist-disc\b/);
    expect(bloco("ul")).toMatch(/\bpl-6\b/);
    expect(bloco("ol")).toMatch(/\blist-decimal\b/);
    // bloco de código rola de lado em vez de estourar a coluna
    expect(bloco("pre")).toMatch(/\boverflow-x-auto\b/);
    // link reconhecível sem depender só da cor
    expect(bloco("a")).toMatch(/\bunderline\b/);
  });

  it("não pede peso acima de 700 nem aperta as letras", () => {
    expect(regra).not.toMatch(/font-(?:extrabold|black)/);
    expect(regra).not.toMatch(/tracking-(?:tight|tighter)/);
    expect(regra).not.toMatch(/uppercase/);
  });

  for (const pagina of PAGINAS) {
    it(`${pagina}: o texto corrido usa texto-de-leitura, não a classe sem regra`, () => {
      const texto = fonte(pagina);
      expect(texto, pagina).toMatch(/className="texto-de-leitura(?: [^"]*)?"/);
      expect(texto, pagina).not.toMatch(/className="[^"]*(?<![\w-])prose(?![\w-])/);
    });
  }

  it("o plugin de tipografia continua fora: a regra é do projeto", () => {
    expect(fonte("package.json")).not.toMatch(/@tailwindcss\/typography/);
  });
});
