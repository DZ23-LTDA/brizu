import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Um só módulo de login no e2e (tests/e2e/support/equipe-de-teste.ts): só ele e
 * o pedido da sessão ao Auth (support/sessao-pela-api.ts) montam a sessão do
 * navegador. Um spec que gravasse a sessão à mão duplicaria a regra (onde o app a
 * guarda, o contexto ativo, a senha fora dos erros) e voltaria a divergir.
 */
const RAIZ = join(__dirname, "..", "e2e");
const PERMITIDOS = new Set(["support/equipe-de-teste.ts", "support/sessao-pela-api.ts"]);
// montar a sessão do app: a chave/valor do supabase-js ou a chave "...-auth-token"
const MONTA_SESSAO = /\b(chaveDaSessao|valorDaSessao)\b|auth-token/;

function arquivos(pasta: string): string[] {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? arquivos(join(pasta, e.name))
      : /\.(ts|tsx|mjs|js)$/.test(e.name)
        ? [join(pasta, e.name)]
        : [],
  );
}

describe("e2e: login só pelo módulo único", () => {
  it("nenhum arquivo fora do módulo de login monta a sessão do navegador", () => {
    const todos = arquivos(RAIZ).map((a) => relative(RAIZ, a).replace(/\\/g, "/"));
    expect(todos.length).toBeGreaterThan(20);
    const fora = todos.filter(
      (a) => !PERMITIDOS.has(a) && MONTA_SESSAO.test(readFileSync(join(RAIZ, a), "utf8")),
    );
    expect(fora).toEqual([]);
  });

  it("o módulo de login é quem monta a sessão (a trava não confere o vazio)", () => {
    expect(readFileSync(join(RAIZ, "support/equipe-de-teste.ts"), "utf8")).toMatch(MONTA_SESSAO);
  });
});
