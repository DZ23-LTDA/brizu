// Alvo dos roteiros de banco em Node: a mesma regra do scripts/db/alvo-do-banco.sh.
// UMA variável, BRIZU_DB_CONTAINER (padrão brizu-supabase-db). SUPABASE_DB_CONTAINER
// (o nome dos roteiros de e2e e do CI) apontando para outro contêiner é recusada.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";

export const NOME_SORTEADO = /^brizu-ensaio-([a-z0-9]{1,16}-)?[0-9a-f]{12}$/;

/** O contêiner escolhido, ou a recusa (saída 2) antes de qualquer docker exec. */
export function alvoDoBanco(env = process.env) {
  const alvo = env.BRIZU_DB_CONTAINER || "brizu-supabase-db";
  if (env.SUPABASE_DB_CONTAINER && env.SUPABASE_DB_CONTAINER !== alvo) {
    recusar(
      `SUPABASE_DB_CONTAINER=${env.SUPABASE_DB_CONTAINER} não escolhe o banco destes roteiros (o alvo seria ${alvo}). Use BRIZU_DB_CONTAINER.`,
    );
  }
  return alvo;
}

/**
 * Por que o CI NÃO prova ser esta execução, ou null quando prova: GITHUB_RUN_ID e
 * GITHUB_RUN_ATTEMPT só com dígitos, RUNNER_TEMP uma pasta existente, BRIZU_CI_EXECUCAO no
 * formato <run_id>-<tentativa>-<32 hex> desta execução E a mesma marca gravada no
 * próprio banco (app.ci_execucao, sorteada e gravada pela action
 * banco-descartavel-pronto). A marca é lida por um SELECT só de leitura; `docker`
 * roda o docker (trocado só nos testes).
 */
export function semMarcaDoCi(container, env = process.env, docker = rodarDocker) {
  const id = env.GITHUB_RUN_ID ?? "";
  const tentativa = env.GITHUB_RUN_ATTEMPT ?? "";
  if (!/^[0-9]+$/.test(id)) return "CI sem GITHUB_RUN_ID numérico";
  if (!/^[0-9]+$/.test(tentativa)) return "CI sem GITHUB_RUN_ATTEMPT numérico";
  if (!pastaExiste(env.RUNNER_TEMP)) return "CI sem RUNNER_TEMP";
  const marca = env.BRIZU_CI_EXECUCAO ?? "";
  if (!new RegExp(`^${id}-${tentativa}-[0-9a-f]{32}$`).test(marca))
    return "BRIZU_CI_EXECUCAO não é a marca desta execução";
  const r = docker(
    [
      "exec",
      "-i",
      container,
      "psql",
      "-X",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-qAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-v",
      `marca=${marca}`,
    ],
    SQL_MARCA_DO_CI,
  );
  if (r.status !== 0 || r.stdout.trim() !== "true")
    return "o banco não tem a marca desta execução do CI";
  return null;
}

// uma pasta que existe; qualquer erro (sem permissão, caminho que passa por um
// arquivo, nome longo demais) conta como não existir: a guarda recusa, não quebra
function pastaExiste(caminho) {
  if (!caminho) return false;
  try {
    return statSync(caminho).isDirectory();
  } catch {
    return false;
  }
}

function rodarDocker(args, entrada) {
  const r = spawnSync("docker", args, { encoding: "utf8", input: entrada });
  return { status: r.status, stdout: r.stdout ?? "" };
}

const SQL_MARCA_DO_CI = `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                 JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                WHERE d.datname = current_database() AND s.setrole = 0
                  AND ('app.ci_execucao=' || :'marca') = ANY (s.setconfig))::text;
`;

/**
 * Recusa (saída 2) o que não é banco descartável: vale o CI numa máquina do GitHub
 * (GITHUB_ACTIONS=true E RUNNER_ENVIRONMENT=github-hosted; não o self-hosted do PC) com
 * a marca desta execução no banco (semMarcaDoCi), ou o contêiner do
 * scripts/db/ensaio-descartavel.sh (nome sorteado E rótulo brizu.ensaio de 24 hex; com
 * BRIZU_ENSAIO_TOKEN, igual a ele).
 */
export function exigirDescartavel(container, env = process.env) {
  const motivo = (m) =>
    recusar(
      `${container} não é banco descartável (${m}). Este roteiro grava ou compara com o banco recriado pelas migrações: rode no scripts/db/ensaio-descartavel.sh (BRIZU_DB_CONTAINER=brizu-ensaio-...).`,
    );
  if (env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted") {
    const falta = semMarcaDoCi(container, env);
    if (falta) motivo(falta);
    return;
  }
  if (!NOME_SORTEADO.test(container)) motivo("o nome não é o sorteado pelo ensaio");
  const r = spawnSync(
    "docker",
    ["inspect", "--format", '{{index .Config.Labels "brizu.ensaio"}}', container],
    { encoding: "utf8" },
  );
  const rotulo = r.status === 0 ? r.stdout.trim() : "";
  if (!/^[0-9a-f]{24}$/.test(rotulo)) motivo("sem o rótulo brizu.ensaio");
  if (env.BRIZU_ENSAIO_TOKEN && rotulo !== env.BRIZU_ENSAIO_TOKEN)
    motivo("o rótulo brizu.ensaio não é o do ensaio em curso");
}

function recusar(texto) {
  console.error(`RECUSADO: ${texto}`);
  process.exit(2);
}
