import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/*
 * Escala única de títulos (hierarquia editorial, 2026-12-22).
 *
 * Cada papel de título tem um utilitário em src/styles.css (titulo-hero, titulo-pagina,
 * titulo-tela, titulo-secao, titulo-bloco, titulo-subsecao, titulo-cartao, titulo-item). As telas que já
 * entraram na escala usam o utilitário do papel nos h1, h2 e h3, e não classes de tamanho, peso
 * ou espaçamento de letras soltas: era assim que o mesmo papel acabava com cinco tamanhos.
 *
 * Tela nova na escala: acrescente o arquivo em ARQUIVOS.
 */
const RAIZ = join(__dirname, "..", "..");
const fonte = (arquivo: string) => readFileSync(join(RAIZ, arquivo), "utf8");

const PAPEIS = [
  "titulo-hero",
  "titulo-pagina",
  "titulo-tela",
  "titulo-secao",
  "titulo-bloco",
  "titulo-subsecao",
  "titulo-cartao",
  "titulo-item",
];

const ARQUIVOS = [
  "src/routes/$slug.tsx",
  "src/components/shop/secoes-da-loja.tsx",
  "src/components/booking-wizard/BookingWizardSteps.tsx",
  "src/components/booking-wizard/StepClientInfo.tsx",
  "src/components/booking-wizard/BookingConfirmation.tsx",
  "src/routes/_authenticated/app/index.tsx",
  "src/routes/_authenticated/app/historico.tsx",
  "src/routes/_authenticated/admin/index.tsx",
  "src/components/admin/hoje-no-inicio.tsx",
  "src/components/admin/medicao-de-retorno.tsx",
  "src/routes/index.tsx",
  "src/components/marketing/app-promo-section.tsx",
  "src/components/marketing/vitrine-sistema.tsx",
  "src/routes/planos.tsx",
  "src/routes/funcionalidades.tsx",
  "src/components/public/public-layout.tsx",
  "src/components/blog/blog-post-card.tsx",
  "src/routes/blog.$slug.tsx",
  "src/routes/sobre.tsx",
  "src/routes/faq.tsx",
];

/** a tag de abertura de cada h1, h2 e h3 do arquivo, inteira */
function titulos(texto: string): string[] {
  return [...texto.matchAll(/<h[123]\b[^>]*>/g)].map((m) => m[0]);
}

const SOLTAS =
  /(?<![\w-])(?:[a-z-]+:)*(?:(?:text-(?:xs|sm|base|lg|xl|[2-9]xl)|font-(?:thin|light|normal|medium|semibold|bold|extrabold|black)|uppercase)(?![\w-])|tracking-)/;

describe("escala única de títulos", () => {
  it("os utilitários de cada papel existem em src/styles.css", () => {
    const css = fonte("src/styles.css");
    for (const papel of [...PAPEIS, "rotulo", "nota"]) {
      expect(css, papel).toMatch(new RegExp(`@utility ${papel} \\{`));
    }
  });

  it("nenhum papel pede peso acima de 700, aperta as letras ou força maiúsculas", () => {
    const css = fonte("src/styles.css");
    const regras = [...css.matchAll(/@utility (?:titulo-[a-z]+|rotulo|nota) \{([^}]*)\}/g)].map(
      (m) => m[1],
    );
    expect(regras).toHaveLength(PAPEIS.length + 2);
    for (const regra of regras) {
      expect(regra).not.toMatch(/font-(?:extrabold|black)/);
      expect(regra).not.toMatch(/tracking-(?:tight|tighter|wide|wider|widest)/);
      expect(regra).not.toMatch(/uppercase/);
    }
  });

  for (const arquivo of ARQUIVOS) {
    it(`${arquivo}: todo h1, h2 e h3 usa um papel da escala, sem classe solta`, () => {
      const tags = titulos(fonte(arquivo));
      expect(tags.length, arquivo).toBeGreaterThan(0);
      for (const tag of tags) {
        const papeis = PAPEIS.filter((p) => new RegExp(`(?<![\\w-])${p}(?![\\w-])`).test(tag));
        expect(papeis, `${arquivo}: ${tag}`).toHaveLength(1);
        expect(tag, `${arquivo}: ${tag}`).not.toMatch(SOLTAS);
      }
    });
  }

  it("a régua pega classe solta, com ou sem variante de tela", () => {
    for (const ruim of [
      '<h2 className="text-2xl">',
      '<h1 className="titulo-pagina sm:text-5xl">',
      '<h2 className="titulo-bloco font-black">',
      '<h3 className="titulo-cartao tracking-tighter">',
      '<h2 className="titulo-bloco uppercase">',
    ]) {
      expect(ruim).toMatch(SOLTAS);
    }
    for (const bom of [
      '<h2 id={id} className="titulo-bloco flex items-center gap-2">',
      '<h1 className="titulo-pagina [overflow-wrap:anywhere]">',
      '<h2 className="titulo-cartao text-muted-foreground text-center">',
    ]) {
      expect(bom).not.toMatch(SOLTAS);
    }
  });
});
