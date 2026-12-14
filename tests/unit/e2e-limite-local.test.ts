import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * O roteiro do agendamento zera o limite de reservas do acesso local. Só pode
 * tocar no banco depois das marcas de banco local, e só nessas chaves. Aqui o
 * `docker` é um dublê que anota o SQL e responde o que o cenário pede.
 */
const barras = (caminho: string) => caminho.split("\\").join("/");
const ROTEIRO = barras(resolve(__dirname, "../../scripts/e2e/agendamento-banco-local.sh"));
const pastas: string[] = [];

function rodar(marcas: "true" | "false", posse = true, chavePublica = "chave-publica-de-teste") {
  const pasta = barras(mkdtempSync(join(tmpdir(), "limite-local-")));
  pastas.push(pasta);
  const log = `${pasta}/sql.log`;
  writeFileSync(log, "");
  // "semente já existe": 1, para o roteiro parar logo depois do ponto testado
  writeFileSync(
    `${pasta}/docker`,
    [
      "#!/usr/bin/env bash",
      'sql="$* $(cat 2>/dev/null)"',
      `echo "$sql" >> "${log}"`,
      'case "$sql" in',
      `  *pg_locks*) echo ${posse ? 1 : 0} ;;`,
      `  *ambiente_local*) echo ${marcas} ;;`,
      "  *ci-semente-*) echo 1 ;;",
      "esac",
      "",
    ].join("\n"),
  );
  chmodSync(`${pasta}/docker`, 0o755);
  const r = spawnSync("bash", ["-c", `PATH="${pasta}:$PATH" bash "${ROTEIRO}"`], {
    env: {
      ...process.env,
      TMPDIR: pasta,
      E2E_BASE_URL: "http://127.0.0.1:1",
      E2E_SUPABASE_URL: "http://127.0.0.1:2",
      // o login dos specs é pela API: o executor exige a chave pública
      SUPABASE_PUBLISHABLE_KEY: chavePublica,
      E2E_SUPABASE_PUBLISHABLE_KEY: "",
      E2E_BANCO_DESCARTAVEL: "0",
      // como se viesse de scripts/db/segurar-trava-do-banco.sh (testado à parte em
      // tests/sql/trava-do-banco.sh): o roteiro confere a posse no dublê do docker
      // (a marca leva o pid de um ancestral: o deste processo do vitest)
      BRIZU_TRAVA_DO_BANCO: `brizu-trava-${process.pid}-abc`,
      // uma chave herdada não troca a trava dos executores
      BRIZU_TRAVA_CHAVE: "brizu-trava-teste-outra",
    },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: r.status, erro: r.stderr, sql: readFileSync(log, "utf8") };
}

describe("limite de reservas zerado só no banco local", () => {
  afterEach(() => {
    for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
  });

  it("sem as marcas de banco local, recusa e não apaga nada", () => {
    const r = rodar("false");
    expect(r.status).not.toBe(0);
    expect(r.erro).toContain("banco sem as marcas de banco local");
    expect(r.sql).not.toContain("DELETE");
  });

  it("sem a chave pública do Supabase, recusa antes de tocar no banco", () => {
    const r = rodar("true", true, "");
    expect(r.status).not.toBe(0);
    expect(r.erro).toContain("SUPABASE_PUBLISHABLE_KEY é obrigatória");
    expect(r.sql).toBe("");
  });

  it("com a marca da trava sem sessão dona, recusa antes de tocar no banco", () => {
    const r = rodar("true", false);
    expect(r.status).not.toBe(0);
    expect(r.erro).toContain("não aponta para uma sessão viva segurando a trava");
    expect(r.sql).toContain("pg_locks");
    expect(r.sql).not.toContain("ambiente_local");
    expect(r.sql).not.toContain("DELETE");
  });

  it("com as marcas, apaga só as chaves do acesso local", () => {
    const { sql } = rodar("true");
    // passou pela conferência da trava antes de qualquer outra consulta
    expect(sql.indexOf("pg_locks")).toBeGreaterThanOrEqual(0);
    expect(sql.indexOf("pg_locks")).toBeLessThan(sql.indexOf("ambiente_local"));
    expect(sql).toContain("hashtext('brizu-test-db-local')");
    expect(sql).not.toContain("brizu-trava-teste-outra");
    expect(sql.split("DELETE FROM public.rate_limit_buckets")).toHaveLength(2);
    // a lista inteira, e nada além dela: nenhuma outra condição amplia o escopo
    const exclusao = sql.slice(sql.indexOf("DELETE FROM public.rate_limit_buckets")).split(";")[0]!;
    expect(exclusao).toMatch(
      /^DELETE FROM public\.rate_limit_buckets\s+WHERE key IN \([^)]*\)\s*$/,
    );
    expect(exclusao.match(/'[^']*'/g)).toEqual(
      ["booking", "booking_captcha"].flatMap((limite) =>
        ["unknown", "127.0.0.1", "::1"].map((ip) => `'public_${limite}:${ip}'`),
      ),
    );
  });
});
