// Alvo dos roteiros de banco em Node: a mesma regra do scripts/db/alvo-do-banco.sh.
// UMA variável, BRIZU_DB_CONTAINER (padrão brizu-supabase-db). SUPABASE_DB_CONTAINER
// (o nome dos roteiros de e2e e do CI) apontando para outro contêiner é recusada.
import { spawnSync } from "node:child_process";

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
 * Recusa (saída 2) o que não é banco descartável: vale o CI numa máquina do GitHub
 * (GITHUB_ACTIONS=true E RUNNER_ENVIRONMENT=github-hosted; não o self-hosted do PC) ou o contêiner do scripts/db/ensaio-descartavel.sh (nome
 * sorteado E rótulo brizu.ensaio de 24 hex; com BRIZU_ENSAIO_TOKEN, igual a ele).
 */
export function exigirDescartavel(container, env = process.env) {
  if (env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted") return;
  const motivo = (m) =>
    recusar(
      `${container} não é banco descartável (${m}). Este roteiro grava ou compara com o banco recriado pelas migrações: rode no scripts/db/ensaio-descartavel.sh (BRIZU_DB_CONTAINER=brizu-ensaio-...).`,
    );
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
