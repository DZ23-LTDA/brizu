import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Comissão é somada no banco (R63, migração 20261124003146): a API corta qualquer lista em 1.000
 * linhas, e quem soma a lista mostra menos do que se deve, sem aviso. Ler a tabela direto no app
 * traz o defeito de volta e faz a tela, o painel e a Sofia dizerem números diferentes.
 */
describe("comissões só pelas rotinas do banco", () => {
  const fontes = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((f) => `src/${f.replaceAll("\\", "/")}`)
    .filter((f) => /\.tsx?$/.test(f));
  const quem = (texto: RegExp) => fontes.filter((f) => texto.test(readFileSync(f, "utf8")));

  it("nenhum arquivo do app lê a tabela commissions", () => {
    expect(fontes.length).toBeGreaterThan(500);
    expect(quem(/\.from\(\s*["'`]commissions["'`]/)).toEqual([]);
  });

  it("a tela, o painel e a Sofia leem a mesma rotina", () => {
    expect(quem(/["']brizu_comissoes_minhas["']/)).toEqual([
      "src/lib/financeiro/comissoes.ts",
      "src/routes/api/sofia/chat.ts",
    ]);
    expect(quem(/lerMinhasComissoes\(/).sort()).toEqual([
      "src/lib/financeiro/comissoes.ts",
      "src/routes/_authenticated/professional.comissoes.tsx",
      "src/routes/_authenticated/professional.index.tsx",
    ]);
  });
});
