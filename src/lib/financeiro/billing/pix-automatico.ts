/**
 * Checkout da Stripe com cartão E Pix (decisão da dona, 2026-11-27: o Brizu
 * cobra só pela Stripe; a Woovi saiu).
 *
 * Assinatura com Pix usa o Pix Automático: o cliente autoriza no app do banco
 * um mandato com valor e ciclo, e as renovações são debitadas sozinhas
 * (https://docs.stripe.com/billing/subscriptions/pix). O recurso existe a
 * partir da versão 2026-04-22 da API; o SDK instalado fixa uma anterior, então
 * a sessão de checkout é criada com a versão pedida por chamada.
 *
 * Sem mandato explícito a Stripe usa teto de R$ 400 por cobrança e ciclo
 * mensal — o anual (até R$ 1.847,16) e o semestral falhariam. Por isso o teto
 * é o valor do próprio plano e o ciclo é o do plano. Valores do ciclo
 * conferidos nos tipos oficiais do SDK stripe 23.2.0
 * (Checkout.SessionCreateParams.PaymentMethodOptions.Pix.MandateOptions).
 */
import {
  CICLOS_VENDIDOS,
  cicloDoCatalogo as traduzirCiclo,
  type CicloVendido,
} from "@/lib/financeiro/billing/catalog";
import type { BillingCycle } from "@/data/stripe-catalog";

/** Nome do plano no app do banco (igual nos dois checkouts: a chave da Stripe exige os mesmos dados). */
export function nomeDoPlano(tier: string): string {
  const nomes: Record<string, string> = {
    starter: "Starter",
    pro: "Pro",
    premium: "Premium",
    enterprise: "Enterprise",
  };
  return nomes[tier] ?? tier;
}

/** Primeira versão da API com Pix recorrente no checkout. */
export const STRIPE_API_VERSION_PIX = "2026-04-22.dahlia";

const CICLO_DO_MANDATO: Record<BillingCycle, "monthly" | "halfyearly" | "yearly"> = {
  monthly: "monthly",
  sixMonth: "halfyearly",
  annual: "yearly",
};

/** Ciclo do catálogo a partir do ciclo usado no app; desconhecido = erro. */
export function cicloDoCatalogo(ciclo: string): BillingCycle {
  // tradução única em @/lib/financeiro/billing/catalog; aqui só a guarda para texto não confiável
  if (ciclo === "annual") return "annual";
  if ((CICLOS_VENDIDOS as readonly string[]).includes(ciclo)) {
    return traduzirCiclo(ciclo as CicloVendido);
  }
  throw new Error("CICLO_DESCONHECIDO");
}

/**
 * Campos da sessão de checkout (modo assinatura) que liberam cartão e Pix
 * Automático. `valorCentavos` é o preço do plano (o teto de cada cobrança).
 */
export function opcoesCartaoEPix(ciclo: BillingCycle, valorCentavos: number, nomeDoPlano: string) {
  if (!Number.isInteger(valorCentavos) || valorCentavos <= 0) {
    throw new Error("VALOR_DO_PLANO_INVALIDO");
  }
  return {
    payment_method_types: ["card", "pix"],
    payment_method_options: {
      pix: {
        mandate_options: {
          // teto por cobrança = o valor do plano; "maximum" deixa cobrar menos
          // (ex.: cupom) mas nunca mais que o plano
          amount: valorCentavos,
          amount_type: "maximum",
          currency: "brl",
          payment_schedule: CICLO_DO_MANDATO[ciclo],
          // nome que aparece no app do banco
          reference: `Brizu ${nomeDoPlano}`.slice(0, 35),
          amount_includes_iof: "never",
        },
      },
    },
  } as const;
}

/**
 * Resultado da criação da sessão, já classificado para a tela decidir:
 * - `ok`: redirecionar para a Stripe;
 * - `ambigua`: a resposta se perdeu (rede/timeout/erro 5xx) e a sessão PODE
 *   existir — NÃO oferecer outro meio (risco de cobrar duas vezes); tentar de novo
 *   reaproveita a mesma sessão pela chave de idempotência.
 */
export type ResultadoCheckout =
  | { tipo: "ok"; url: string; id: string }
  | { tipo: "ambigua" }
  | { tipo: "tentar_de_novo" }
  | { tipo: "ja_assinado" }
  | { tipo: "aguardando_pagamento" }
  | { tipo: "indisponivel" };

export function erroDeTransporte(e: unknown): boolean {
  const t = (e as { type?: string })?.type;
  const status = (e as { statusCode?: number })?.statusCode;
  return (
    t === "StripeConnectionError" ||
    t === "StripeAPIError" ||
    (typeof status === "number" && status >= 500)
  );
}

/**
 * Classifica uma falha ANTES de criar a sessão (cliente, chave, consulta de
 * preço): só indisponibilidade real da Stripe vira "indisponível".
 * Excesso de requisições pede nova tentativa; o resto é erro de verdade.
 */
export function falhaAntesDaSessao(e: unknown): "indisponivel" | "tentar_de_novo" | null {
  const t = (e as { type?: string })?.type;
  const status = (e as { statusCode?: number })?.statusCode;
  const msg = (e as Error)?.message ?? "";
  if (/STRIPE_(SANDBOX|LIVE)_API_KEY is not configured/.test(msg)) return "indisponivel";
  // SÓ configuração AUSENTE (nenhuma chave) vira "indisponível" (ErroConfigStripe
  // com código STRIPE_NOT_CONFIGURED). Chave malformada, em CONFLITO ou de OUTRO
  // ambiente e STRIPE_ENV inválido/ambíguo (STRIPE_KEY_INVALID, STRIPE_ENV_INVALID,
  // STRIPE_CONFIG_INVALID do billing) são configuração errada: caem no erro real abaixo,
  // como credencial recusada — pode existir sessão anterior e outro meio cobraria
  // em dobro. Comparado pelo código (não só pelo nome) para não puxar o servidor.
  const codigo = (e as { code?: string })?.code;
  if ((e as { name?: string })?.name === "ErroConfigStripe" && codigo === "STRIPE_NOT_CONFIGURED") {
    return "indisponivel";
  }
  if (msg === "STRIPE_NOT_CONFIGURED") return "indisponivel";
  if (
    // credencial/permissão recusada NÃO entra: pode existir sessão anterior da
    // loja, e outro meio cobraria em dobro — falha fechado (erro real)
    t === "StripeConnectionError" ||
    t === "StripeAPIError" ||
    (typeof status === "number" && status >= 500)
  ) {
    return "indisponivel";
  }
  if (t === "StripeRateLimitError" || status === 429) return "tentar_de_novo";
  return null;
}

/** A recusa é da parte do Pix (parâmetro, método ou versão da API)? */
export function recusaDoPix(e: unknown): boolean {
  const param = String((e as { param?: string })?.param ?? "");
  const code = String((e as { code?: string })?.code ?? "");
  const msg = String((e as Error)?.message ?? "").toLowerCase();
  return (
    param.startsWith("payment_method_options[pix]") ||
    // a lista de meios só conta como recusa do Pix quando o erro cita o Pix
    (param.startsWith("payment_method_types") && msg.includes("pix")) ||
    code === "payment_method_unactivated" ||
    code === "payment_method_not_available" ||
    // versão da API pedida por chamada indisponível para a conta
    (code === "" && param === "" && msg.includes("api version"))
  );
}
