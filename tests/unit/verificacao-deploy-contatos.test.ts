import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * A verificação de deploy (supabase/verificacoes/deploy-rotinas-agendadas.sql)
 * é o roteiro que trava o deploy se uma rotina agendada faltar em produção. Ela
 * só roda contra produção, então o que se confere aqui é o próprio roteiro (como
 * em google-agenda-renovar.test.ts): a importação dos contatos do Google
 * precisa estar na lista dele. O comportamento da rotina está em
 * tests/sql/google-contatos-fila-comportamento.sql.
 */
describe("verificação de deploy: contatos do Google", () => {
  it("o roteiro de deploy exige a rotina de importação de contatos", () => {
    const v = readFileSync("supabase/verificacoes/deploy-rotinas-agendadas.sql", "utf8");
    expect(v).toContain("brizu-importar-contatos-google");
  });
});
