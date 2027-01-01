/**
 * O executor das capturas da homologação
 * (scripts/e2e/homologacao-capturas-banco-local.sh) só aplica as fixtures no banco
 * descartável do CI: fora do runner do GitHub Actions, sem o contêiner do banco dele,
 * com o banco local compartilhado do PC (pelo nome OU por ID/apelido, conferido no
 * nome real do contêiner) ou sem a execução do CI que marca o banco, recusa antes de
 * qualquer SQL (condição 2 da D8: a fixture nasce e morre só no banco do CI). Um
 * `docker` falso no PATH responde ao inspect e reprova qualquer outro comando (um
 * `docker exec` seria SQL).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROTEIRO = join(
  __dirname,
  "..",
  "..",
  "scripts",
  "e2e",
  "homologacao-capturas-banco-local.sh",
);
const FALSO = mkdtempSync(join(tmpdir(), "docker-falso-"));
writeFileSync(
  join(FALSO, "docker"),
  [
    "#!/bin/sh",
    'case "$1" in',
    '  inspect) [ -n "${DOCKER_NOME_FALSO:-}" ] || exit 1; echo "$DOCKER_NOME_FALSO" ;;',
    '  *) echo "docker falso: comando inesperado: $1" >&2; exit 99 ;;',
    "esac",
    "",
  ].join("\n"),
);
chmodSync(join(FALSO, "docker"), 0o755);
afterAll(() => rmSync(FALSO, { recursive: true, force: true }));

// o mínimo para passar das guardas de ambiente (a recusa vem antes de qualquer SQL)
const BASE = {
  PATH: `${FALSO}${delimiter}${process.env.PATH ?? ""}`,
  E2E_BASE_URL: "http://127.0.0.1:3100",
  E2E_SUPABASE_URL: "http://127.0.0.1:54321",
  E2E_CAPTURAS_DIR: "/tmp/capturas-nunca-criadas",
  SUPABASE_PUBLISHABLE_KEY: "chave-publica-de-teste",
};
const NO_ACTIONS = { GITHUB_ACTIONS: "true", RUNNER_TEMP: "/tmp" };

function rodar(env: Record<string, string>) {
  return spawnSync("bash", [ROTEIRO], { encoding: "utf8", env: { ...BASE, ...env } });
}

describe("capturas da homologação: só no banco descartável do CI", () => {
  it("fora do GitHub Actions, recusa sem aplicar nada", () => {
    const r = rodar({ SUPABASE_DB_CONTAINER: "supabase_db_ci" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("só rodam no banco descartável do CI");
    expect(r.stderr).toContain("nada foi aplicado");
  });

  it("no Actions, sem o contêiner do banco dele, recusa (sem padrão para o banco do PC)", () => {
    const r = rodar(NO_ACTIONS);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("o nome do contêiner do banco descartável do CI é obrigatório");
  });

  it.each([
    ["pelo nome", "brizu-supabase-db"],
    ["por ID (o nome real é o do banco do PC)", "3f2a9c1b7d4e"],
  ])("com o banco local compartilhado do PC %s, recusa", (_rotulo, alvo) => {
    const r = rodar({
      ...NO_ACTIONS,
      SUPABASE_DB_CONTAINER: alvo,
      DOCKER_NOME_FALSO: "/brizu-supabase-db",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("brizu-supabase-db é o banco local compartilhado do PC");
  });

  it("sem conseguir conferir o contêiner, recusa", () => {
    const r = rodar({ ...NO_ACTIONS, SUPABASE_DB_CONTAINER: "nao-existe" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("não foi possível conferir o contêiner do banco");
  });

  it("sem a execução do CI que marca o banco descartável, recusa", () => {
    const r = rodar({
      ...NO_ACTIONS,
      SUPABASE_DB_CONTAINER: "supabase_db_ci",
      DOCKER_NOME_FALSO: "/supabase_db_ci",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("sem GITHUB_RUN_ID e GITHUB_RUN_ATTEMPT");
  });
});
