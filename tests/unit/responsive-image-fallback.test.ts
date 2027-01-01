/**
 * O texto de "imagem indisponível" do ResponsiveImage ficava com opacity-50 sobre o fundo claro do
 * cartão: 2,17:1 no tema claro e 3,01:1 no escuro, em 12 px (axe color-contrast, serious; achado da
 * qa/ no /blog com post publicado). O texto herda text-muted-foreground, que já tem contraste
 * medido nos dois temas (contraste-tokens.test.ts), sem opacidade por cima.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { estiloDoAviso } from "@/lib/ui/aviso-de-imagem";

describe("ResponsiveImage, imagem indisponível", () => {
  it("o texto do aviso não usa opacidade (herda a cor do token)", () => {
    const fonte = readFileSync("src/components/ui/responsive-image.tsx", "utf8");
    const aviso = fonte.slice(
      fonte.indexOf("Imagem indisponível") - 120,
      fonte.indexOf("Imagem indisponível") + 40,
    );
    expect(aviso).toContain('className="text-xs font-bold"');
    expect(aviso).not.toMatch(/opacity-\d+/);
  });

  it("o rótulo de tipo da paleta de comandos (texto ativo de 12 px) também não usa opacidade", () => {
    const fonte = readFileSync("src/components/command-palette.tsx", "utf8");
    expect(fonte).toContain('<span className="ml-auto text-xs">{r.type}</span>');
  });

  it("o contêiner do aviso não herda a opacidade da imagem (opacity-10 em contato.tsx apagava o texto)", () => {
    const fonte = readFileSync("src/components/ui/responsive-image.tsx", "utf8");
    expect(fonte).toContain("className?.replace(");
    expect(fonte).toMatch(/opacity-\\d\+/);
  });

  it("a caixa do aviso mantém a proporção e não passa da largura do contêiner", () => {
    // a capa da loja (600x750) num celular: a largura do contêiner (até 600) e a altura pela proporção
    expect(estiloDoAviso(600, 750)).toEqual({
      width: "100%",
      maxWidth: 600,
      height: "auto",
      aspectRatio: "600 / 750",
    });
    expect(estiloDoAviso("48", "48")).toMatchObject({ maxWidth: 48, aspectRatio: "48 / 48" });
    // com unidade não dá para calcular a proporção: vale o que veio
    expect(estiloDoAviso("48px", "48px")).toEqual({ width: "48px", height: "48px" });
  });

  it("sem as duas medidas, a caixa leva só o que veio (nada inventado)", () => {
    expect(estiloDoAviso(600, undefined)).toEqual({ width: 600, height: undefined });
    expect(estiloDoAviso(undefined, undefined)).toEqual({ width: undefined, height: undefined });
  });
});
