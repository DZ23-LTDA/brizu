/**
 * G4 (parte 1): cidade com poucas lojas não é página de resultado para o
 * buscador. Abaixo deste número de lojas ativas (elegíveis na vitrine,
 * public.marketplace_shops), a página da cidade sai do índice (noindex) e do
 * sitemap; continua útil para quem chega, com o convite para indicar um salão.
 *
 * Vale para cidade. A página de UF segue a regra anterior (sai do índice só sem
 * nenhuma loja).
 */
export const LOJAS_MINIMAS_PARA_INDICE = 3;

/** A cidade tem lojas ativas suficientes para ser indexada e ir ao sitemap? */
export function cidadeIndexavel(lojasAtivas: number): boolean {
  return lojasAtivas >= LOJAS_MINIMAS_PARA_INDICE;
}
