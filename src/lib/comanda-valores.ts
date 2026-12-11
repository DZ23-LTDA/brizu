/**
 * Valores de dinheiro de uma comanda (PLANO-BRIZU R27).
 *
 * Contrato do banco: `comandas.total_cents` JÁ é o valor líquido, com o desconto
 * aplicado; `discount_cents` só registra quanto foi descontado.
 *  - comanda aberta: o gatilho `refresh_open_comanda_total` grava
 *    total = soma dos itens - desconto (supabase/migrations/20261124000000_brizu_schema_inicial.sql);
 *  - comanda fechada: `dz23_close_comanda` grava total = subtotal - desconto,
 *    com o desconto limitado ao subtotal (mesma migração, `v_total := v_subtotal - v_discount`).
 * Subtrair `discount_cents` de `total_cents` de novo mostrava MENOS que o valor
 * real (o mesmo erro corrigido em Pagamentos no 2.3k).
 */

/** Valor da comanda para mostrar: `total_cents`, que já é o líquido. */
export function valorDaComanda(comanda: { total_cents: number | null | undefined }): number {
  const total = Number(comanda.total_cents ?? 0);
  return Number.isFinite(total) ? Math.max(0, total) : 0;
}

/**
 * Quanto `dz23_close_comanda` vai gravar ao fechar com um desconto manual:
 * soma dos itens menos o desconto, com o desconto entre 0 e a soma
 * (`least(greatest(desconto, 0), subtotal)`). Devolve null quando o valor não
 * dá para prever no navegador: desconto ilegível ou cupom (calculado no servidor).
 */
export function previstoAoFechar(
  itens: ReadonlyArray<{ total_cents: number | null | undefined }>,
  desconto: { centavos: number | null; temCupom: boolean },
): number | null {
  if (desconto.temCupom) return null;
  const manual = desconto.centavos ?? 0;
  if (!Number.isFinite(manual)) return null;
  const subtotal = itens.reduce((soma, item) => soma + Number(item.total_cents ?? 0), 0);
  if (!Number.isFinite(subtotal)) return null;
  const aplicado = Math.min(Math.max(manual, 0), Math.max(subtotal, 0));
  return Math.max(0, subtotal - aplicado);
}

/** Total recebido de comandas fechadas: soma de `total_cents` (já líquido). */
export function totalRecebidoCentavos(
  comandas: ReadonlyArray<{ total_cents: number | null | undefined }>,
): number {
  return comandas.reduce((soma, c) => soma + valorDaComanda(c), 0);
}
