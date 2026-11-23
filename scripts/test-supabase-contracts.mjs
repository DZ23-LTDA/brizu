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

const files = readdirSync(testDirectory)
  .filter((name) => name.endsWith(".sql"))
  .sort();

let failed = false;
for (const file of files) {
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
    { input: readFileSync(resolve(testDirectory, file)), encoding: "utf8" },
  );
  process.stdout.write(`\n[db-contract] ${file}\n`);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    failed = true;
    process.stderr.write(`[db-contract] FAILED: ${file} (exit ${result.status})\n`);
  }
}

if (failed) process.exitCode = 1;
