/**
 * As ações dos specs de captura da homologação têm limite: sem `actionTimeout`, o
 * Playwright espera sem fim (o padrão é 0) por um elemento que não aparece, e a
 * variação inteira estoura o teto apontando só o `finally` (foi o que a qa/ mostrou
 * na D8: um seletor que a tela não desenha com um profissional só). Com o limite, a
 * falha sai em 1 min com o localizador que faltou. Este teste prova a configuração
 * em todo spec homologacao-*.spec.ts; um spec novo sem ela reprova.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const E2E = join(__dirname, "..", "e2e");
const specs = readdirSync(E2E).filter((n) => /^homologacao-.*\.spec\.ts$/.test(n));

describe("capturas da homologação: nenhuma ação espera sem fim", () => {
  it("existe ao menos um spec de captura", () => {
    expect(specs.length).toBeGreaterThan(0);
  });

  it.each(specs)("%s limita as ações (test.use com actionTimeout)", (nome) => {
    const texto = readFileSync(join(E2E, nome), "utf8");
    const limite = texto.match(/^test\.use\(\{ actionTimeout: (\d+)(?:_(\d+))? \}\);$/m);
    expect(limite, "sem test.use({ actionTimeout }) no topo do spec").not.toBeNull();
    const ms = Number(`${limite![1]}${limite![2] ?? ""}`);
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThanOrEqual(120_000);
  });
});
