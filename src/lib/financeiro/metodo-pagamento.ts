/**
 * Nome em português do método de pagamento gravado na comanda
 * (`comandas.payment_method`: cash, pix, credit, debit, other; online quando o site cobriu tudo; varias quando
 * foram duas ou mais, com o valor de cada uma em private.brizu_formas_da_comanda). As telas de
 * Pagamentos e Recebimentos mostravam o valor cru ("Cash", "Credit") —
 * PLANO-BRIZU 2.3. Valor desconhecido aparece como veio; vazio, "Não informado".
 */
const ROTULOS: Record<string, string> = {
  cash: "Dinheiro",
  pix: "PIX",
  credit: "Crédito",
  debit: "Débito",
  other: "Outro",
  online: "Pago online",
  varias: "Mais de uma forma",
  clube: "Clube",
  pacote: "Pacote",
};

export function rotuloMetodoPagamento(metodo: string | null | undefined): string {
  const m = metodo?.trim();
  if (!m) return "Não informado";
  return ROTULOS[m.toLowerCase()] ?? m;
}

/** Formas de pagamento aceitas na venda de pacote (brizu_vender_pacote, 20261124003157). */
export const FORMAS_DE_PAGAMENTO_DO_PACOTE = ["cash", "pix", "credit", "debit", "other"] as const;
export type FormaDePagamentoDoPacote = (typeof FORMAS_DE_PAGAMENTO_DO_PACOTE)[number];
