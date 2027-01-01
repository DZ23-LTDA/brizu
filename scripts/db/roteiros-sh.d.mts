/**
 * Tipos de scripts/db/roteiros-sh.mjs (a lista fechada de roteiros .sh do
 * test-db-local, com a linha final de sucesso de cada um).
 */

/** Roteiro (caminho a partir da raiz) → começo exato da linha final de sucesso. */
export const SH_PERMITIDOS: ReadonlyMap<string, string>;

/**
 * A saída do roteiro tem a linha final de sucesso dele (aceito o prefixo
 * "NOTICE:" do psql)? Roteiro fora da lista: false.
 */
export function temLinhaFinal(arquivo: string, saida: string | null | undefined): boolean;
