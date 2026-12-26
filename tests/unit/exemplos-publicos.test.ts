/**
 * A lista explícita dos exemplos públicos (scripts/e2e/exemplos-publicos.json), a
 * única exceção da checagem de dado pessoal das capturas da homologação, é
 * exatamente o que o código do app traz escrito em src/ e public/. Um e-mail,
 * telefone ou CPF novo no código reprova este teste: quem o escreveu confere que
 * não é dado real de pessoa e só então o acrescenta à lista (revisão explícita, em
 * vez de liberar tudo o que estiver no código).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { publicosDoCodigo } from "../../scripts/e2e/conferir-capturas-publicas.mjs";

const RAIZ = join(__dirname, "..", "..");

describe("capturas da homologação: exemplos públicos conferidos um a um", () => {
  it("a lista é exatamente o que src/ e public/ trazem com forma de dado pessoal", () => {
    const lista = JSON.parse(
      readFileSync(join(RAIZ, "scripts", "e2e", "exemplos-publicos.json"), "utf8"),
    ) as { valores: string[] };
    const noCodigo = [...publicosDoCodigo(RAIZ)].sort();
    expect(noCodigo).toEqual([...lista.valores].sort());
  });
});
