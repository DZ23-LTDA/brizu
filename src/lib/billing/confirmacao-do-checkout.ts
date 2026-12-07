/**
 * Decide o que a tela de retorno do checkout do plano pode afirmar (TEC-11).
 *
 * O estado do plano da loja (`shops.plan_status`) NÃO prova que o checkout atual
 * foi pago: uma loja já `trialing` ou `active` que desistiu do novo pagamento
 * apareceria como "aprovado". Por isso a tela só afirma aprovação a partir da
 * PRÓPRIA sessão de checkout da Stripe, conferida no servidor:
 *  - a sessão foi aberta para esta loja (`metadata.shop_id`) e por este usuário
 *    (`client_reference_id`), como grava `abrirCheckoutDoPlano`;
 *  - `status = complete` e `payment_status` pago (ou sem pagamento devido, no
 *    caso de período de teste). Pix Automático conclui a sessão antes de o
 *    dinheiro cair (`unpaid`): isso é "processando", nunca "aprovado".
 */

/** Só os campos da sessão que a decisão usa (subconjunto de Stripe.Checkout.Session). */
export type SessaoDeCheckout = {
  status: string | null;
  payment_status: string | null;
  client_reference_id: string | null;
  metadata: Record<string, string> | null;
  /** Criação da sessão (segundos desde a época, como a Stripe envia). */
  created: number | null;
};

/** Sessão mais antiga que isso não é "o pagamento que acabou de fazer". */
export const VALIDADE_DA_SESSAO_S = 24 * 60 * 60;

export type EstadoDaConfirmacao =
  | "aprovado"
  | "processando"
  | "nao_concluido"
  | "nao_vinculado"
  | "expirada";

/** Formato do id que a Stripe põe em `{CHECKOUT_SESSION_ID}`. */
export const ID_DE_SESSAO = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

export function decidirConfirmacao(
  sessao: SessaoDeCheckout,
  esperado: { loja: string; usuario: string },
  agoraMs: number = Date.now(),
): EstadoDaConfirmacao {
  if (sessao.metadata?.shop_id !== esperado.loja) return "nao_vinculado";
  // só sessão de checkout de PLANO (abrirCheckoutDoPlano grava plan e price_id);
  // um pagamento de outra coisa da mesma loja não vira "plano aprovado"
  if (!sessao.metadata?.plan || !sessao.metadata?.price_id) return "nao_vinculado";
  if (sessao.client_reference_id !== esperado.usuario) return "nao_vinculado";
  // endereço guardado com uma sessão antiga não vira "aprovado agora": a tela
  // manda conferir o plano, sem afirmar nada sobre cobrança
  if (!sessao.created) return "nao_vinculado";
  if (agoraMs / 1000 - sessao.created > VALIDADE_DA_SESSAO_S) return "expirada";
  if (sessao.status !== "complete") return "nao_concluido";
  if (sessao.payment_status === "paid" || sessao.payment_status === "no_payment_required") {
    return "aprovado";
  }
  return "processando";
}
