/**
 * Três frentes trocam trechos de brizu_comissoes_lista (20261124003474, 003482 e 003532) sobre o que estiver no banco. Aqui
 * as trocas rodam em ordem sobre o texto da função, com a mesma regra do banco: o trecho tem de existir uma vez só. Desfazer
 * qualquer uma não pode levar junto o que as outras puseram.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const MIGRACOES = "supabase/migrations";
const REVERSOES = "docs/deploy/rollback";
const DEFINE = "20261124003179";
type Troca = { de: string; para: string };

const ler = (caminho: string) => readFileSync(caminho, "utf8").replaceAll("\r\n", "\n");
const achar = (pasta: string, versao: string) => {
  const arquivo = readdirSync(pasta).find((f) => f.startsWith(versao));
  if (!arquivo) throw new Error(`${pasta}: falta a ${versao}`);
  return ler(`${pasta}/${arquivo}`);
};

const LITERAL = String.raw`(?:\$(\w*)\$([\s\S]*?)\$\{tag}\$|'((?:[^']|'')*)')`;
const TROCA = new RegExp(
  String.raw`trocar\(\s*'public\.brizu_comissoes_lista\([^']*'\s*,\s*${LITERAL.replace("{tag}", "1")}\s*,\s*${LITERAL.replace("{tag}", "4")}\s*\)`,
  "g",
);
const trocas = (sql: string): Troca[] =>
  [...sql.matchAll(TROCA)].map((m) => ({
    de: m[2] ?? m[3]!.replaceAll("''", "'"),
    para: m[5] ?? m[6]!.replaceAll("''", "'"),
  }));

function aplicar(funcao: string, lista: Troca[], quem: string) {
  return lista.reduce((texto, { de, para }) => {
    const partes = texto.split(de);
    if (partes.length !== 2)
      throw new Error(`${quem}: trecho encontrado ${partes.length - 1} vezes: ${de}`);
    return partes.join(para);
  }, funcao);
}

const base = (() => {
  const sql = achar(MIGRACOES, DEFINE);
  const inicio = sql.indexOf("FUNCTION public.brizu_comissoes_lista(");
  return sql.slice(inicio, sql.indexOf("$$;", inicio));
})();

const NOSSA = "20261124003482";
const ida = trocas(achar(MIGRACOES, NOSSA));
const volta = trocas(achar(REVERSOES, NOSSA));

/** O que a 3474 deixa no fim da lista: campos a mais entre "desfeita" e o fecho. */
const comCamposAMais = aplicar(
  base,
  [
    {
      de: "'desfeita', p.desfeita_em IS NOT NULL\n",
      para: "'desfeita', p.desfeita_em IS NOT NULL,\n                 'questionamentos', (SELECT jsonb_agg(q.id ORDER BY q.id))\n",
    },
  ],
  "campos a mais",
);

describe("quem concluiu, na lista de comissões (3482)", () => {
  it.each([
    ["sobre a função original", base],
    ["depois de outra frente pôr campos no fim da lista", comCamposAMais],
  ])("entra e sai %s, sem levar nada junto", (_nome, antes) => {
    expect(ida).toHaveLength(2);
    expect(volta).toHaveLength(2);
    const depois = aplicar(antes, ida, NOSSA);
    expect(depois).toContain("'concluido_por'");
    expect(aplicar(depois, volta, `desfazer ${NOSSA}`)).toBe(antes);
  });

  it("todas as trocas do repositório entram na ordem dos números e saem na ordem contrária", () => {
    const versoes = readdirSync(MIGRACOES)
      .filter((f) => f > DEFINE && trocas(ler(`${MIGRACOES}/${f}`)).length > 0)
      .map((f) => f.slice(0, 14))
      .sort();
    expect(versoes).toContain(NOSSA);
    const estados = [base];
    for (const v of versoes) estados.push(aplicar(estados.at(-1)!, trocas(achar(MIGRACOES, v)), v));
    for (const v of [...versoes].reverse()) {
      const texto = aplicar(estados.pop()!, trocas(achar(REVERSOES, v)), `desfazer ${v}`);
      expect(texto, `desfazer ${v}`).toBe(estados.at(-1));
    }
  });

  it("a 3482 sai do meio e deixa as outras de pé", () => {
    const outras = readdirSync(MIGRACOES)
      .filter((f) => f > DEFINE && !f.startsWith(NOSSA))
      .sort()
      .flatMap((f) => trocas(ler(`${MIGRACOES}/${f}`)));
    const semNos = aplicar(base, outras, "as outras");
    const todas = readdirSync(MIGRACOES)
      .filter((f) => f > DEFINE)
      .sort()
      .flatMap((f) => trocas(ler(`${MIGRACOES}/${f}`)));
    expect(aplicar(aplicar(base, todas, "todas"), volta, `desfazer ${NOSSA}`)).toBe(semNos);
  });
});
