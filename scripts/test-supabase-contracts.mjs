import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const testDirectory = resolve("supabase/tests");
const configuredContainer = process.env.SUPABASE_DB_CONTAINER;
const candidates = execFileSync(
  "docker",
  ["ps", "--filter", "name=^/supabase_db_", "--format", "{{.Names}}"],
  { encoding: "utf8" },
)
  .split(/\r?\n/)
  .map((name) => name.trim())
  .filter(Boolean);

const container = configuredContainer ?? (candidates.length === 1 ? candidates[0] : null);
if (!container) {
  throw new Error(
    "Set SUPABASE_DB_CONTAINER to the disposable local Supabase DB container. " +
      `Detected ${candidates.length} candidates.`,
  );
}

// Alguns contratos escrevem (dentro de transação desfeita) numa loja real do
// banco: só rodam em banco marcado como local, como o test-db-local.mjs.
const marcas = spawnSync(
  "docker",
  [
    "exec",
    "-i",
    container,
    "psql",
    "-X",
    "-At",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    "postgres",
    "-d",
    "postgres",
    "-c",
    "select (to_regclass('private.ambiente_local') is not null)::text || '|' || " +
      "exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase " +
      "where d.datname = current_database() and 'app.ambiente=local' = any(s.setconfig))::text",
  ],
  { encoding: "utf8" },
);
if (marcas.status !== 0 || marcas.stdout.trim() !== "true|true") {
  throw new Error(
    `RECUSADO: ${container} não tem as duas marcas de banco local ` +
      "(private.ambiente_local e app.ambiente=local); os contratos só rodam no PC.",
  );
}

const files = readdirSync(testDirectory)
  .filter((name) => name.endsWith(".sql"))
  .sort();

let failed = false;
for (const file of files) {
  // Contrato vazio, truncado ou trocado por "SELECT 1" passaria com saída 0:
  // cada arquivo precisa ter ao menos uma asserção de um formato conhecido.
  const fonte = readFileSync(resolve(testDirectory, file), "utf8");
  if (!/RAISE\s+EXCEPTION|must_fail\s*\(|_CHECK=/i.test(fonte)) {
    failed = true;
    process.stderr.write(`[db-contract] FAILED: ${file} não tem nenhuma asserção\n`);
    continue;
  }
  const result = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "supabase_admin",
      "-d",
      "postgres",
    ],
    { input: fonte, encoding: "utf8" },
  );
  process.stdout.write(`\n[db-contract] ${file}\n`);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    failed = true;
    process.stderr.write(`[db-contract] FAILED: ${file} (exit ${result.status})\n`);
  }
  // Os contratos que imprimem *_CHECK={...} não abortam o psql: a checagem só
  // vale se alguém a lê. Lê stdout E stderr (RAISE NOTICE sai no stderr), extrai
  // o JSON depois de "_CHECK=" e exige "confirmed": true; JSON ilegível também
  // derruba.
  const saida = `${result.stdout || ""}\n${result.stderr || ""}`;
  // Cada CHECK declarado no arquivo ('XXX_CHECK=' || jsonb_build_object('name',
  // 'nome', ...)) tem de aparecer na saída EXATAMENTE uma vez, pelo nome: um
  // CHECK removido, pulado, duplicado no lugar de outro ou inesperado derruba.
  const declarados = [
    ...fonte.matchAll(/[A-Z_]+_CHECK='\s*\|\|\s*jsonb_build_object\(\s*'name'\s*,\s*'([^']+)'/g),
  ].map((m) => m[1]);
  const emitidos = new Map();
  for (const m of saida.matchAll(/[A-Z_]+_CHECK=(\{[^\n]*\})/g)) {
    let nome = "(ilegível)";
    try {
      nome = String(JSON.parse(m[1]).name);
    } catch {
      // cai como nome inesperado abaixo
    }
    emitidos.set(nome, (emitidos.get(nome) ?? 0) + 1);
  }
  const problemas = [
    ...declarados
      .filter((n) => emitidos.get(n) !== 1)
      .map((n) => `${n}: emitido ${emitidos.get(n) ?? 0} vez(es)`),
    ...[...emitidos.keys()]
      .filter((n) => !declarados.includes(n))
      .map((n) => `${n}: não declarado no arquivo`),
  ];
  if (new Set(declarados).size !== declarados.length)
    problemas.push("nome de CHECK repetido no arquivo");
  if (problemas.length) {
    failed = true;
    for (const p of problemas) process.stderr.write(`[db-contract] FAILED: ${file} — ${p}\n`);
  }
  for (const m of saida.matchAll(/[A-Z_]+_CHECK=(\{[^\n]*\})/g)) {
    let confirmado = false;
    try {
      confirmado = JSON.parse(m[1]).confirmed === true;
    } catch {
      confirmado = false;
    }
    if (!confirmado) {
      failed = true;
      process.stderr.write(`[db-contract] FAILED CHECK: ${m[0].trim()}\n`);
    }
  }
}

if (failed) process.exitCode = 1;
