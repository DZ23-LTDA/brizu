/**
 * Tipos de scripts/db/alvo-do-banco.mjs (a guarda dos roteiros de banco em Node).
 */

/** O nome sorteado pelo scripts/db/ensaio-descartavel.sh. */
export const NOME_SORTEADO: RegExp;

/** O contêiner escolhido (BRIZU_DB_CONTAINER), ou a recusa (saída 2). */
export function alvoDoBanco(env?: NodeJS.ProcessEnv): string;

/** O que roda o docker: argumentos e entrada; devolve a saída e o código. */
export type RodarDocker = (
  args: string[],
  entrada: string,
) => { status: number | null; stdout: string };

/**
 * Por que o CI não prova ser esta execução (variáveis e marca no próprio banco),
 * ou null quando prova.
 */
export function semMarcaDoCi(
  container: string,
  env?: NodeJS.ProcessEnv,
  docker?: RodarDocker,
): string | null;

/** Recusa (saída 2) o que não é banco descartável. */
export function exigirDescartavel(container: string, env?: NodeJS.ProcessEnv): void;
