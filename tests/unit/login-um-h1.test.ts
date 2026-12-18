import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A tela de login tem um h1 em toda largura: o título do formulário, dentro do
// <main>. O painel de identidade (hidden lg:flex) só aparece de lg em diante e
// usa h2; se ele tivesse o h1, o celular ficaria sem h1 e o desktop com dois.

const login = readFileSync(new URL("../../src/routes/login.tsx", import.meta.url), "utf8")
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");

describe("login: um h1 em toda largura", () => {
  it("um só h1, dentro do <main>, com o título do formulário", () => {
    const h1s = [...login.matchAll(/<h1\b/g)];
    expect(h1s).toHaveLength(1);
    const main = login.indexOf("<main");
    expect(main).toBeGreaterThanOrEqual(0);
    expect(h1s[0].index).toBeGreaterThan(main);
    expect(h1s[0].index).toBeLessThan(login.indexOf("</main>", main));
    const fim = login.indexOf("</h1>", h1s[0].index);
    expect(fim).toBeGreaterThan(0);
    const h1 = login.slice(h1s[0].index, fim);
    // escondido em alguma largura, o celular ou o desktop ficaria sem h1
    expect(h1.slice(0, h1.indexOf(">"))).not.toMatch(/\bhidden\b|sr-only/);
    expect(h1).toMatch(/Acesse sua conta/);
    expect(h1).toMatch(/Crie sua conta/);
  });

  it("os painéis escondidos no celular não têm h1", () => {
    const abertura = /<section\b[^>]*className="[^"]*\bhidden\b[^"]*\blg:flex\b[^"]*"/g;
    const paineis = [...login.matchAll(abertura)];
    expect(paineis.length).toBeGreaterThanOrEqual(2);
    for (const p of paineis) {
      const fim = login.indexOf("</section>", p.index);
      expect(fim).toBeGreaterThan(p.index);
      expect(login.slice(p.index, fim)).not.toMatch(/<h1\b/);
    }
  });
});
