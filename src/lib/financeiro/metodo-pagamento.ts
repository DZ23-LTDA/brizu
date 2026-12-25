/**
 * Nome em português do método de pagamento gravado na comanda
 * (`comandas.payment_method`: cash, pix, credit, debit; online quando o site cobriu tudo). As telas de
 * Pagamentos e Recebimentos mostravam o valor cru ("Cash", "Credit") —
 * PLANO-BRIZU 2.3. Valor desconhecido aparece como veio; vazio, "Não informado".
 */
const ROTULOS: Record<string, string> = {
  cash: "Dinheiro",
  pix: "PIX",
  credit: "Crédito",
  debit: "Débito",
  online: "Pago online",
};

export function rotuloMetodoPagamento(metodo: string | null | undefined): string {
  const m = metodo?.trim();
  if (!m) return "Não informado";
  return ROTULOS[m.toLowerCase()] ?? m;
}
