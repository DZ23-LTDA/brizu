/**
 * Foco visível de 2 px em todo controle (dimensão 6): a regra de base do CSS cobre o que não tem
 * estilo próprio, e os componentes comuns de campo não ficam com anel de 1 px. A medição de verdade
 * (contraste e espessura no navegador) está em tests/e2e/axe-estados.spec.ts; o contraste do anel
 * contra cada superfície, em contraste-tokens.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/styles.css", "utf8");

describe("foco visível", () => {
  it("a regra de base dá 2 px na cor do anel a todo :focus-visible", () => {
    const regra = /:focus-visible\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(regra).toMatch(/outline:\s*2px solid var\(--color-ring\)/);
    expect(regra).toMatch(/outline-offset:\s*2px/);
    // a segunda cor: o halo na cor da página aparece onde o anel some (seção da cor do anel)
    expect(regra).toMatch(/box-shadow:\s*0 0 0 2px var\(--color-background\)/);
    // dentro de @layer base: a classe de utilitário (focus-visible:outline-none) vence
    const base = css.slice(css.indexOf("@layer base {"));
    expect(base).toContain(":focus-visible {");
  });

  it("os campos da busca da home não têm desenho próprio: o halo global sai (shadow-none) e o anel é o do rótulo", () => {
    const home = readFileSync("src/routes/index.tsx", "utf8");
    const campos = home.match(/className="min-w-0 bg-transparent[^"]*outline-none[^"]*"/g) ?? [];
    expect(campos).toHaveLength(2);
    for (const c of campos) expect(c).toContain("shadow-none");
    // o cartão da busca é bg-white nos dois temas: o anel do rótulo tem de ser escuro (marca fixa), não o
    // gold-ink, que no tema escuro é coral claro e dava 2,29:1 sobre o branco (qa/ 50976606637)
    const rotulos = home.match(/<label className="grid gap-1[^"]*focus-within:ring-[^"]*"/g) ?? [];
    expect(rotulos).toHaveLength(2);
    for (const r of rotulos) {
      expect(r).toContain("focus-within:ring-marinho");
      expect(r).not.toContain("gold-ink");
    }
  });

  it("o rodapé navy tem foco claro: o anel navy do tema claro some nele", () => {
    expect(css).toMatch(
      /footer\.bg-marinho :focus-visible\s*\{\s*outline-color:\s*oklch\(0\.968 0\.007 80\.7\)/,
    );
    const rodape = readFileSync("src/components/public/public-footer.tsx", "utf8");
    expect(rodape).toContain('<footer className="bg-marinho');
  });

  it("os campos comuns usam anel de 2 px, nunca de 1 px", () => {
    for (const arquivo of ["input", "textarea", "select", "checkbox", "slider"]) {
      const fonte = readFileSync(`src/components/ui/${arquivo}.tsx`, "utf8");
      expect(fonte, arquivo).toMatch(/focus(-visible)?:ring-2/);
      expect(fonte, arquivo).not.toMatch(/focus(-visible)?:ring-1/);
    }
  });

  it("nenhum link ou campo some com o contorno sem pôr outro indicador de 2 px no lugar", () => {
    const rodape = readFileSync("src/components/public/public-footer.tsx", "utf8");
    // o rodapé é escuro nos dois temas: contorno coral de 2 px (a cor do anel padrão não aparece nele)
    expect(rodape).not.toMatch(/inline-block outline-none/);
    expect(rodape).toContain("focus-visible:outline-2");
    expect(rodape).toContain("focus-visible:outline-gold");
    const blog = readFileSync("src/routes/blog.$slug.tsx", "utf8");
    expect(blog).toContain("outline-none focus:border-primary focus-visible:ring-2");
  });

  it("a célula da grade da agenda usa o anel do tema (3:1 nos dois temas), nunca o dourado (2,8:1 no fundo da coluna)", () => {
    const grade = readFileSync("src/components/agenda/timeline-day.tsx", "utf8");
    const celula =
      /"absolute left-0 right-0 transition focus-visible:[^"]*"/.exec(grade)?.[0] ?? "";
    expect(celula).toContain("focus-visible:outline-2");
    expect(celula).toContain("focus-visible:outline-ring");
    expect(celula).not.toContain("outline-gold");
    // o anel do tema tem 3:1 contra o fundo da coluna (bg-card) nos dois temas: par ["ring", "card", 3]
    // em contraste-tokens.test.ts
    const pares = readFileSync("tests/unit/contraste-tokens.test.ts", "utf8");
    expect(pares).toContain('["ring", "card", 3]');
  });

  it("a pesquisa do menu do painel tem nome acessível próprio, não só o placeholder", () => {
    const menu = readFileSync("src/routes/_authenticated/admin/route.tsx", "utf8");
    expect(menu).toMatch(/placeholder="Pesquisar módulos\.\.\."\s+aria-label="Pesquisar módulos"/);
  });
});
