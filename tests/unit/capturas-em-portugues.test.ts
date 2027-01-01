/**
 * A CONFIGURAÇÃO do idioma do Chromium nas capturas da homologação (PH-16): sem
 * ela, os campos nativos de data e hora saíam no formato americano ("12/21/2026",
 * "07:30 AM") mesmo com locale pt-BR no contexto. No Linux do CI o --lang não
 * basta (o Chromium ignora a opção lá e lê o idioma do ambiente; a run 50989296191
 * ainda saiu com "07:30 AM"): o lançamento leva LC_ALL, LANG e LANGUAGE. Este teste só
 * prova que a opção está no suporte e em todo spec de captura; o desenho do campo
 * não aparece no DOM, só nos pixels: a prova do efeito é a captura do artefato da
 * qa/ (o e2e não roda no PC).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const E2E = join(__dirname, "..", "e2e");

describe("capturas da homologação: configuração do idioma do Chromium", () => {
  it("o suporte das capturas lança o Chromium com --lang=pt-BR e o ambiente em pt-BR", () => {
    // lido como texto: importar o suporte do e2e no vitest puxaria o @playwright/test
    const suporte = readFileSync(join(E2E, "support", "capturas.ts"), "utf8");
    const bloco = suporte.match(/export const CHROMIUM_EM_PORTUGUES = \{[\s\S]*?\n\};/)?.[0];
    expect(bloco, "CHROMIUM_EM_PORTUGUES no suporte").toBeDefined();
    expect(bloco).toContain('args: ["--lang=pt-BR"]');
    // no Linux o --lang é ignorado: sem estas três o campo de hora volta a "07:30 AM"
    expect(bloco).toContain('LC_ALL: "pt_BR.UTF-8"');
    expect(bloco).toContain('LANG: "pt_BR.UTF-8"');
    expect(bloco).toContain('LANGUAGE: "pt_BR:pt"');
    // o ambiente herdado vem antes, para não sobrescrever o idioma
    expect(bloco!.indexOf("process.env")).toBeLessThan(bloco!.indexOf("LC_ALL"));
  });

  const specs = readdirSync(E2E).filter((n) => /^homologacao-.*\.spec\.ts$/.test(n));

  it("existe ao menos um spec de captura", () => {
    expect(specs.length).toBeGreaterThan(0);
  });

  it.each(specs)("%s aplica a configuração do idioma (test.use)", (nome) => {
    const texto = readFileSync(join(E2E, nome), "utf8");
    expect(texto).toMatch(/^test\.use\(CHROMIUM_EM_PORTUGUES\);$/m);
  });
});
