import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { argumentosDoNode, typecheck } from "./typecheck.mjs";

const pasta = mkdtempSync(join(tmpdir(), "typecheck-"));
after(() => rmSync(pasta, { recursive: true, force: true }));

function projeto(nome, fonte) {
  const config = join(pasta, `tsconfig.${nome}.json`);
  writeFileSync(join(pasta, `${nome}.ts`), fonte);
  writeFileSync(config, JSON.stringify({ compilerOptions: { types: [] }, files: [`${nome}.ts`] }));
  return config;
}

test("projeto sem erro sai com 0, usando os argumentos extras", () => {
  const r = typecheck(["-p", projeto("certo", "export const n: number = 1;\n")], {
    stdio: "pipe",
  });
  assert.equal(r.codigo, 0, r.saida);
  assert.equal(r.aviso, "");
});

test("erro de tipo sai diferente de 0, com a saída do tsc e sem aviso de aborto", () => {
  const r = typecheck(["-p", projeto("errado", 'export const n: number = "um";\n')], {
    stdio: "pipe",
  });
  assert.notEqual(r.codigo, 0);
  assert.match(r.saida, /error TS2322/);
  assert.equal(r.aviso, "");
});

test("node que aborta avisa que não houve resultado e sai diferente de 0", () => {
  const tsc = join(pasta, "tsc-que-aborta.cjs");
  writeFileSync(tsc, "process.abort();\n");
  const r = typecheck([], { tsc, stdio: "pipe" });
  assert.notEqual(r.codigo, 0);
  assert.match(r.aviso, /TYPECHECK ABORTOU/);
});

test("teto já definido em NODE_OPTIONS é respeitado; sem ele, entra o padrão", () => {
  assert.deepEqual(argumentosDoNode({ NODE_OPTIONS: "--max-old-space-size=2400" }), []);
  assert.deepEqual(argumentosDoNode({ NODE_OPTIONS: "--max-old-space-size-percentage=50" }), []);
  assert.deepEqual(argumentosDoNode({ NODE_OPTIONS: "--no-warnings" }), [
    "--max-old-space-size=4096",
  ]);
  assert.deepEqual(argumentosDoNode({}), ["--max-old-space-size=4096"]);
});
