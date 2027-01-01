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

function rodar(
  marcas: "true" | "false",
  posse = true,
  chavePublica = "chave-publica-de-teste",
  grupo = "todos",
  chaveServico = "chave-servico-de-teste",
  baseUrl = "http://127.0.0.1:1",
) {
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
  // como se viesse de scripts/db/segurar-trava-do-banco.sh (testado à parte em
  // tests/sql/trava-do-banco.sh): o roteiro confere a posse no dublê do docker.
  // No Windows, o Git Bash precisa de duas coisas: a pasta do dublê sem "C:" no PATH (os
  // dois-pontos partiriam a entrada e o docker DE VERDADE seria chamado) e a marca montada
  // pelo próprio bash, porque o pid do vitest não existe na árvore de processos dele
  const comando = [
    `p="${pasta}"`,
    'if command -v cygpath >/dev/null; then p=$(cygpath -u "$p"); fi',
    'export PATH="$p:$PATH" BRIZU_TRAVA_DO_BANCO="brizu-trava-$$-abc"',
    // sem o dublê na frente, não roda: nunca encostar no banco de verdade
    '[ "$(command -v docker)" = "$p/docker" ] || { echo "dublê do docker fora do PATH" >&2; exit 97; }',
    `bash "${ROTEIRO}"`,
  ].join("\n");
  const r = spawnSync("bash", ["-c", comando], {
    env: {
      ...process.env,
      TMPDIR: pasta,
      E2E_BASE_URL: baseUrl,
      E2E_SUPABASE_URL: "http://127.0.0.1:2",
      // o login dos specs é pela API: o executor exige a chave pública
      SUPABASE_PUBLISHABLE_KEY: chavePublica,
      E2E_SUPABASE_PUBLISHABLE_KEY: "",
      // o R094 (grupo 3 e "todos") exige a chave de serviço do Supabase local antes de
      // semear; o zerar do limite vem depois dela, então o teste a fornece. Sobrescreve
      // o ambiente para não depender de uma chave herdada do CI ou do PC.
      SUPABASE_SERVICE_ROLE_KEY: chaveServico,
      // a prova do trace não está em jogo aqui: mantém o guarda da chave de serviço ativo
      E2E_PROVA_TRACE: "0",
      E2E_BANCO_DESCARTAVEL: "0",
      E2E_GRUPO: grupo,
      // uma chave herdada não troca a trava dos executores
      BRIZU_TRAVA_CHAVE: "brizu-trava-teste-outra",
    },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: r.status, erro: r.stderr, sql: readFileSync(log, "utf8") };
}

// no Git Bash abrir processo é lento; teto acima dos 60 s do spawnSync, para o erro dele aparecer
describe("limite de reservas zerado só no banco local", { timeout: 90_000 }, () => {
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

  it("sem a chave de serviço do Supabase, recusa antes de tocar no banco", () => {
    const r = rodar("true", true, "chave-publica-de-teste", "todos", "");
    expect(r.status).not.toBe(0);
    expect(r.erro).toContain("precisa da SUPABASE_SERVICE_ROLE_KEY");
    expect(r.sql).toBe("");
  });

  it("com um grupo que não existe, recusa antes de tocar no banco", () => {
    const r = rodar("true", true, "chave-publica-de-teste", "4");
    expect(r.status).not.toBe(0);
    expect(r.erro).toContain("E2E_GRUPO deve ser todos, 1, 2 ou 3");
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

  it("com uma URL que não é loopback, recusa antes das marcas e do DELETE", () => {
    const r = rodar(
      "true",
      true,
      "chave-publica-de-teste",
      "todos",
      "chave-servico-de-teste",
      "http://brizu-falso.exemplo:1",
    );
    expect(r.status).not.toBe(0);
    expect(r.erro).toContain("não é loopback");
    // a trava já foi conferida, mas o loopback barra antes das marcas e de qualquer apagamento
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
    // e nenhum outro DELETE, em tabela alguma, no caminho exercitado: o único
    // DELETE emitido é o de rate_limit_buckets acima
    expect(sql.match(/DELETE FROM/g)).toHaveLength(1);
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
