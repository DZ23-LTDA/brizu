import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const pasta = join(process.cwd(), "supabase/migrations");
const nome = readdirSync(pasta).find((arquivo) => arquivo.startsWith("20261124003535"))!;
const sql = readFileSync(join(pasta, nome), "utf8");

// a 003369 tira o conteúdo da falha definitiva em 7 dias, contados de processed_at (ou created_at)
it("o descarte das filas não adia o prazo menor: não mexe no relógio e no conteúdo só retira", () => {
  const atualizacoes =
    sql.match(/UPDATE public\.(domain_events|outbox_events|dead_letter_events)[^;]*;/g) ?? [];
  expect(atualizacoes.length).toBeGreaterThan(0);
  for (const trecho of atualizacoes) {
    expect(trecho, trecho).not.toMatch(/\b(processed_at|created_at)\s*=/);
    for (const [, valor] of trecho.matchAll(/payload = ([a-z_.]+)/g))
      expect(valor, trecho).toBe("private.brizu_so_ids");
  }
});

it("a cópia morta perde o conteúdo no prazo mesmo com outro canal pendente; só o evento espera", () => {
  const selecao = /INTO v_filas[\s\S]*?LIMIT _lote\) AS x;/.exec(sql)![0];
  expect(selecao).toMatch(/OR \(\(d\.payload[\s\S]*?AND NOT EXISTS[\s\S]*?'PENDING', 'PROCESSING'/);
  const doEvento = /UPDATE public\.domain_events AS d SET[^;]*o\.id = ANY \(v_filas\)[^;]*;/.exec(
    sql,
  )![0];
  expect(doEvento).toContain("'PENDING', 'PROCESSING'");
});
