/**
 * App nativo (Capacitor) x site.
 *
 * As lojas (Apple 3.1.1, Google Payments) não aceitam a venda dos planos do
 * Brizu dentro do app por um meio de pagamento próprio (Stripe/Woovi). No app,
 * a compra de plano some: o dono do negócio assina pelo site. O agendamento de
 * serviço presencial e o sinal por Pix continuam (serviço consumido fora do
 * app, Apple 3.1.3(e)/3.1.5).
 *
 * Como o app reconhece que está no app: o shell acrescenta MARCA_APP_NATIVO ao
 * user agent (capacitor.config.ts, appendUserAgent). O servidor lê o cabeçalho
 * (recusa criar cobrança) e o navegador marca <html data-app-nativo> ANTES da
 * primeira pintura (script inline em __root.tsx), para o CSS esconder os pontos
 * de compra sem o preço piscar. O valor é "ios" ou "android": a frase sobre o
 * plano muda de uma loja para a outra. Não é controle de segurança — é regra de loja.
 */

export const MARCA_APP_NATIVO = "BrizuApp";

/** O pedido veio do app nativo (pelo user agent)? */
export function ehPedidoDoApp(userAgent: string | null | undefined): boolean {
  return typeof userAgent === "string" && userAgent.includes(MARCA_APP_NATIVO);
}

/** Script inline do <head>: marca o documento quando roda dentro do app. */
export const SCRIPT_MARCA_APP_NATIVO = `(function(){try{var c=window.Capacitor;if(navigator.userAgent.indexOf(${JSON.stringify(
  MARCA_APP_NATIVO,
)})>=0||(c&&typeof c.isNativePlatform==="function"&&c.isNativePlatform())){document.documentElement.setAttribute("data-app-nativo",/Android/.test(navigator.userAgent)?"android":"ios");}}catch(e){}})();`;

/** Para onde vai quem precisa resolver o plano: no aplicativo não se escolhe plano, então abre a tela da assinatura. */
export function telaDoPlano(): "/planos" | "/admin/assinaturas" {
  return document.documentElement.hasAttribute("data-app-nativo")
    ? "/admin/assinaturas"
    : "/planos";
}
