/**
 * Qual meio de pagamento o checkout do site usa (decisão do dono, 2026-11-25):
 * - "stripe" (padrão): cartão + Pix Automático pela Stripe;
 * - "woovi": Pix pela Woovi — para quando for preciso desligar a Stripe.
 *
 * Só UM fica ligado por vez, conferido também no servidor (as duas funções de
 * checkout recusam quando não são o meio ativo): o cliente nunca consegue
 * pagar pelos dois ao mesmo tempo.
 *
 * Troca: variável de ambiente CHECKOUT_GATEWAY=woovi (ou stripe) e reiniciar.
 */
export type GatewayDoCheckout = "stripe" | "woovi";

let avisouValorInvalido = false;

export function gatewayDoCheckout(): GatewayDoCheckout {
  const valor = process.env["CHECKOUT_GATEWAY"];
  if (valor === "woovi") return "woovi";
  if (valor !== undefined && valor !== "" && valor !== "stripe" && !avisouValorInvalido) {
    avisouValorInvalido = true;
    // configuração errada não pode passar em silêncio: fica na Stripe e avisa
    console.error(`[checkout] CHECKOUT_GATEWAY inválido ("${valor}"); usando stripe`);
  }
  return "stripe";
}
