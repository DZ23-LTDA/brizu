/**
 * Quanto as faltas custam, só com os números que a pessoa digita. Sem percentual de
 * recuperação nem dado de mercado: é multiplicação, escrita na tela. A home e /planos
 * usam esta mesma conta (os mesmos números dão o mesmo valor nos dois).
 */

export const SEMANAS_POR_ANO = 52;
export const MAX_FALTAS_POR_SEMANA = 500;
export const MAX_PRECO_CENTAVOS = 1_000_000;

/** Faltas por semana digitadas: nulo quando vazio, NaN quando não é um inteiro até o teto. */
export function faltasDoCampo(texto: string): number | null {
  const limpo = texto.trim();
  if (!limpo) return null;
  if (!/^\d+$/.test(limpo)) return Number.NaN;
  const faltas = Number(limpo);
  return faltas <= MAX_FALTAS_POR_SEMANA ? faltas : Number.NaN;
}

/** Em centavos. O mês é o ano dividido por 12 (52 semanas), para as duas contas fecharem. */
export function custoDasFaltas(faltasPorSemana: number, precoCentavos: number) {
  const ano = faltasPorSemana * precoCentavos * SEMANAS_POR_ANO;
  return { mes: Math.round(ano / 12), ano };
}
