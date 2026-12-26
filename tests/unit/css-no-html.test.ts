import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * O CSS no HTML depende de coisas que se desfazem sem barulho: a opção do
 * TanStack Start, o import do CSS pelo manifesto (e não por link "?url") e a
 * política de segurança que deixa o <style> valer. O e2e css-no-html.spec.ts
 * prova o resultado no artefato; este avisa antes, sem servidor.
 */
const raiz = resolve(__dirname, "../..");
const ler = (arquivo: string) => readFileSync(resolve(raiz, arquivo), "utf8");

describe("CSS dentro do HTML", () => {
  it("a configuração liga inlineCss", () => {
    expect(ler("vite.config.ts")).toMatch(/inlineCss:\s*true/);
  });

  it("o build tira o .css das dependências dos imports dinâmicos", () => {
    // Sem o plugin, o auxiliar de pré-carga do Vite insere <link rel="stylesheet">
    // depois de hidratar (a folha já está no HTML e é baixada de novo).
    // build.modulePreload.resolveDependencies NÃO serve: o Vite junta os .css de volta.
    const config = ler("vite.config.ts");
    expect(config).toMatch(
      /import \{ semCssNoImportDinamico \} from "\.\/scripts\/vite\/sem-css-no-import-dinamico";/,
    );
    const plugins = config.slice(config.indexOf("plugins: ["));
    expect(plugins).toMatch(/\bsemCssNoImportDinamico\(\),/);
    // modulePreload desligado faria o contrário: sobrariam SÓ os .css na lista
    expect(config).not.toMatch(/modulePreload:\s*false/);
  });

  it("o __root importa o CSS e não o liga por link", () => {
    const rotaRaiz = ler("src/routes/__root.tsx");
    expect(rotaRaiz).toMatch(/import\s+["']\.\.\/styles\.css["']/);
    expect(rotaRaiz).not.toMatch(/styles\.css\?url/);
    expect(rotaRaiz).not.toMatch(/rel:\s*["']stylesheet["']/);
  });

  it("a política de segurança aceita estilo dentro da página", () => {
    expect(ler("src/server.ts")).toMatch(/style-src[^"]*'unsafe-inline'/);
  });
});
