/**
 * O app instalado não guarda resposta de dados: uma mensagem apagada não reaparece sem conexão.
 * O service worker é gerado desta configuração.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = readFileSync("vite.config.ts", "utf8");

describe("o que o app guarda para uso sem internet", () => {
  it("só arquivos do próprio app: nenhuma regra de cache de resposta nem de página", () => {
    expect(config).toContain("runtimeCaching: [],");
    expect(config).toContain("navigateFallback: null,");
    expect(config).not.toMatch(/globPatterns:.*(json|html)/);
  });
});
