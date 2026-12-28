import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const pasta = join(process.cwd(), "supabase/migrations");
const nome = readdirSync(pasta).find((arquivo) => arquivo.startsWith("20261124003369"))!;
const sql = readFileSync(join(pasta, nome), "utf8");
const CONTEUDO = ["to", "text", "caption", "file_name"];

it("todo ponto que tira o conteúdo das filas tira telefone, texto, legenda e nome do arquivo", () => {
  const retiradas = sql.match(/payload(?: - '\w+')+/g) ?? [];
  const buscas = sql.match(/payload \?\| ARRAY\[[^\]]*\]/g) ?? [];
  expect(retiradas).toHaveLength(3);
  expect(buscas).toHaveLength(5);
  for (const trecho of [...retiradas, ...buscas])
    for (const campo of CONTEUDO) expect(trecho, trecho).toContain(`'${campo}'`);
});
