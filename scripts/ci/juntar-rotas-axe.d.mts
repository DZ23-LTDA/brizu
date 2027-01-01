/**
 * Tipos de scripts/ci/juntar-rotas-axe.mjs (o registro de rotas do axe de cada
 * origem, com a tentativa mais alta do run num rerun parcial).
 */

/** As origens que gravam o registro: os três grupos do e2e, o banco descartável e o contraste. */
export const ORIGENS: readonly string[];

/** Para cada origem, a pasta da tentativa mais alta (até `tentativa`) deste run. */
export function escolherTentativas(
  nomes: readonly string[],
  runId: string | number,
  tentativa: number,
): {
  escolhidas: Map<string, { nome: string; tentativa: number }>;
  faltando: string[];
};
