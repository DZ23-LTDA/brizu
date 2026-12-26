import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Página pública da loja, de 640 a 1023 px (tablet): a capa não pode virar a primeira
 * tela inteira. Em coluna única a capa padrão (4:5) tinha 736 x 920 px a 768 px de
 * largura e o nome da loja só começava perto de y = 1070. A partir de sm (640 px) a foto fica
 * numa coluna de 280 px, ao lado do nome e do cartão (a foto ocupa duas linhas da grade).
 * O teste lê o JSX: o contrato é a grade e a proporção declarada (sem CLS).
 */
const fonte = readFileSync(resolve(__dirname, "../../src/routes/$slug.tsx"), "utf8");

describe("vitrine da loja: capa no tablet", () => {
  it("tem duas colunas a partir de sm (640 px) e três a partir de lg", () => {
    expect(fonte).toContain(
      "grid gap-8 sm:grid-cols-[280px_minmax(0,1fr)] lg:grid-cols-[280px_minmax(0,1fr)_360px]",
    );
  });

  it("a foto ocupa as duas linhas em sm e volta a uma em lg (no picture e no aviso)", () => {
    expect(fonte).toContain('pictureClassName="sm:row-span-2 lg:row-span-1"');
    expect(fonte).toContain("sm:row-span-2 lg:row-span-1");
  });

  it("mantém a proporção declarada da capa (reserva contra CLS)", () => {
    expect(fonte).toContain('profile.image_url ? "aspect-square" : "aspect-[4/5]"');
    expect(fonte).toContain("width={profile.image_url ? 560 : 600}");
    expect(fonte).toContain("height={profile.image_url ? 560 : 750}");
  });
});
