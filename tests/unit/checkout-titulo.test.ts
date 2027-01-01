/**
 * O título do checkout era um CardTitle (um <div>): a página não tinha h1 (WCAG 2.4.6) e a varredura
 * do axe não conseguia esperar a tela certa. Agora é um h1, com a mesma aparência.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("checkout", () => {
  it("o título é o h1 da página, com a aparência do título de cartão", () => {
    const fonte = readFileSync("src/routes/checkout.tsx", "utf8");
    expect(fonte).toMatch(
      /<h1 className="font-sans text-xl font-semibold leading-none tracking-tight">/,
    );
    expect(fonte.match(/<h1/g)?.length).toBe(1);
    expect(fonte).not.toContain("CardTitle");
  });
});
