import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * A 20261124003442 anota no item da comanda o preço do profissional QUANDO o item entra. Se o profissional da comanda
 * mudar depois, "preços diferentes" volta a acusar o que não é diferença. Hoje nada muda o profissional de uma comanda.
 */
const AVISO = "muda o profissional de uma comanda que já existe: reveja a 3442";

const semComentario = (sql: string) =>
  sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");

/** O que vem depois do SET (até o WHERE) nas instruções que alteram public.comandas. */
function sqlMudaOProfissional(sql: string): boolean {
  return semComentario(sql)
    .split(";")
    .filter((instrucao) => /comandas/i.test(instrucao))
    .some((instrucao) => {
      const alvo =
        /\bUPDATE\s+(?:ONLY\s+)?(?:"?public"?\.)?"?comandas"?(?![\w.])|\bINSERT\s+INTO\s+(?:"?public"?\.)?"?comandas"?(?![\w.])[\s\S]*?\bDO\s+UPDATE\b/i.exec(
          instrucao,
        );
      if (!alvo) return false;
      const mudancas = instrucao.slice(alvo.index + alvo[0].length).split(/\bWHERE\b/i)[0]!;
      return /\bSET\b[\s\S]*?(?<!\.)\bprofessional_id\b"?\s*(?:=|[,)][^=]*=\s*(?:\(|ROW))/i.test(
        mudancas,
      );
    });
}

/** Gravação direta do app em comandas (fora do insert) que leva professional_id. */
const appMudaOProfissional = (codigo: string) =>
  [...codigo.matchAll(/\.from\(\s*["'`]comandas["'`]\s*\)([\s\S]{0,1500}?)(?:;|\.from\()/g)].some(
    ([, depois]) => /\.(update|upsert)\(/.test(depois!) && /professional_id/.test(depois!),
  );

const arquivos = (pasta: string, final: RegExp) =>
  readdirSync(pasta, { recursive: true, encoding: "utf8" })
    .filter((f) => final.test(f) && !/types\.ts$/.test(f))
    .map((f) => `${pasta}/${f}`);

describe("o profissional da comanda não muda depois de aberta", () => {
  it("nenhuma rotina do banco nem tela do app muda", () => {
    const achados = [
      ...arquivos("supabase/migrations", /\.sql$/).filter((f) =>
        sqlMudaOProfissional(readFileSync(f, "utf8")),
      ),
      ...arquivos("src", /\.tsx?$/).filter((f) => appMudaOProfissional(readFileSync(f, "utf8"))),
    ];
    expect(achados.map((f) => `${f} ${AVISO}`)).toEqual([]);
  }, 30_000); // lê todas as migrações

  it.each([
    "UPDATE public.comandas SET professional_id = _novo WHERE id = _id;",
    'UPDATE "public"."comandas" SET "professional_id" = _novo WHERE id = _id;',
    "UPDATE comandas AS c SET status = 'open', professional_id = p.id FROM professionals p WHERE c.id = _id;",
    "UPDATE public.comandas SET (status, professional_id) = ('open', _novo) WHERE id = _id;",
    "INSERT INTO public.comandas (id) VALUES (_id) ON CONFLICT (id) DO UPDATE SET professional_id = _novo;",
  ])("reprova: %s", (sql) => expect(sqlMudaOProfissional(sql)).toBe(true));

  it.each([
    "UPDATE public.comandas SET status = 'closed' WHERE professional_id = _p;",
    "-- UPDATE public.comandas SET professional_id = 1",
    "UPDATE public.comanda_itens SET professional_id = _novo;",
    "INSERT INTO public.comandas (professional_id) VALUES (_p);",
  ])("aceita: %s", (sql) => expect(sqlMudaOProfissional(sql)).toBe(false));

  it("reprova a tela que grava direto", () => {
    const tela = 'await supabase.from("comandas").update({ professional_id: novo }).eq("id", id);';
    expect(appMudaOProfissional(tela)).toBe(true);
    expect(appMudaOProfissional(tela.replace("update", "insert"))).toBe(false);
  });
});
