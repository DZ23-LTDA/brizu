/**
 * UM caminho só para abrir a cobrança de um plano (correção 2, parte c).
 *
 * Os dois pontos de entrada só traduzem o resultado:
 *  - a tela /checkout, por `createStripeCheckoutForPlan` (src/lib/financeiro/stripe-checkout.functions.ts);
 *  - o contrato HTTP `POST /api/shops/:shopId/billing/stripe/checkout`, por
 *    `createStripeCheckout` (src/lib/financeiro/billing.server.ts).
 *
 * Aqui fica tudo o que decide se e quanto se cobra, na mesma ordem para os dois:
 *  1. posse: só a DONA da loja (`is_shop_primary_owner`), conferida aqui mesmo,
 *     com o usuário já autenticado pelo ponto de entrada;
 *  2. ambiente da Stripe (configuração errada = erro real, nunca "indisponível");
 *  3. app nativo não vende plano (regra das lojas);
 *  4. Pix (Woovi) ainda pagável, assinatura Stripe em vigor e Pix pago em dia
 *     (erro de leitura = "tentar de novo", nunca "segue cobrando");
 *  5. preço: SEMPRE do catálogo do servidor (o cliente só escolhe plano e ciclo),
 *     conferido na lista branca e na Stripe (ativo, mesmo id, BRL e o MESMO valor
 *     anunciado) antes de criar a sessão.
 *
 * Classificação de falha ANTES da sessão (decisão do orquestrador, 2026-11-30):
 * só `STRIPE_NOT_CONFIGURED` (nenhuma chave) vira "indisponível"; Stripe fora do
 * ar (conexão, 5xx) ou limite (429) vira "tentar de novo"; configuração errada
 * e credencial recusada (401/403) são erro real. `falhaAntesDaSessao`
 * (pix-automatico.ts) NÃO muda: lá "indisponível" tem outro sentido.
 */
import type Stripe from "stripe";
import { DEFAULT_TZ } from "@/lib/comum/datetime";
import { logger } from "@/lib/infra/logger";
import { ALLOWED_PRICE_IDS, STRIPE_CATALOG, recorrenciaDoCiclo } from "@/data/stripe-catalog";
import {
  cicloDoCatalogo,
  priceFor,
  type CicloVendido,
  type PlanTier,
} from "@/lib/financeiro/billing/catalog";
import { nomeDoPlano, opcoesCartaoEPix } from "@/lib/financeiro/billing/pix-automatico";
import {
  ambienteStripe,
  createStripeClient,
  origemDoCheckout,
  type StripeEnv,
} from "@/lib/financeiro/stripe.server";

type PedidoDeCheckout = {
  shopId: string;
  /** Usuário JÁ autenticado pelo ponto de entrada (sessão ou token conferido). */
  userId: string;
  tier: PlanTier;
  ciclo: CicloVendido;
  caminho: "app" | "api";
  /** O pedido veio do app nativo (só a tela sabe pelo user agent). */
  doAppNativo?: boolean;
};

type ResultadoDoCheckout =
  | { tipo: "ok"; url: string; id: string }
  /** não é a dona da loja (ou a conferência falhou: fecha) */
  | { tipo: "proibido" }
  /** ambiente/chave errados ou credencial recusada: erro real, não passageiro */
  | { tipo: "config_invalida" }
  /** SÓ nenhuma chave da Stripe configurada */
  | { tipo: "indisponivel" }
  | { tipo: "app_nativo" }
  | { tipo: "tentar_de_novo" }
  /** a resposta da Stripe se perdeu: a sessão pode existir (repetir devolve a mesma) */
  | { tipo: "ambigua" }
  | { tipo: "ja_assinado" }
  | { tipo: "aguardando_pagamento" }
  /** plano pago por Pix ainda em dia: não cobra outra vez */
  | { tipo: "pix_em_dia"; ate: string | "sem_prazo" }
  /** preço fora da lista branca, inexistente, inativo ou de outro id na Stripe */
  | { tipo: "preco_inexistente" }
  /** a Stripe cobraria valor ou moeda diferente do anunciado */
  | { tipo: "preco_divergente"; detalhe: string };

type FalhaAntes = "indisponivel" | "tentar_de_novo" | "config_invalida" | "preco_inexistente";

/** Classificação do checkout de PLANO para erro antes de criar a sessão. */
function falhaDoPlanoAntesDaSessao(e: unknown): FalhaAntes | null {
  const erro = e as {
    name?: string;
    code?: string;
    type?: string;
    statusCode?: number;
    message?: string;
  };
  if (erro?.name === "ErroConfigStripe") {
    return erro.code === "STRIPE_NOT_CONFIGURED" ? "indisponivel" : "config_invalida";
  }
  if (erro?.message === "STRIPE_NOT_CONFIGURED") return "indisponivel";
  if (erro?.type === "StripeAuthenticationError" || erro?.type === "StripePermissionError") {
    return "config_invalida";
  }
  if (erro?.code === "resource_missing") return "preco_inexistente";
  const status = typeof erro?.statusCode === "number" ? erro.statusCode : null;
  // passageiro só com prova: sem conexão, limite (429) ou 5xx. Erro da API com
  // 4xx (parâmetro inválido etc.) é configuração/catálogo errado, não "tente
  // de novo" (achado do DeepSeek, correção 2c).
  if (
    erro?.type === "StripeConnectionError" ||
    erro?.type === "StripeRateLimitError" ||
    (status !== null && (status >= 500 || status === 429)) ||
    (erro?.type === "StripeAPIError" && status === null)
  ) {
    return "tentar_de_novo";
  }
  if (status !== null && status >= 400) return "config_invalida";
  return null;
}

async function ehDonaDaLoja(shopId: string, userId: string): Promise<"sim" | "nao" | "erro"> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // Conferida com o usuário que o ponto de entrada autenticou. A função exige
  // owner_id = usuário (dona de verdade; membro "admin" NÃO abre cobrança).
  const { data, error } = await supabaseAdmin.rpc("is_shop_primary_owner", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (error) {
    // falha de leitura NÃO é "não é a dona": não cobra, mas deixa tentar de
    // novo (um 403 gastaria a chave de idempotência do pedido)
    logger.error("[checkout] conferência de dona falhou (não cobra)", { shopId, code: error.code });
    return "erro";
  }
  return data === true ? "sim" : "nao";
}

const HORA_MS = 60 * 60 * 1000;

/**
 * Quando a Stripe cobra a nova dona pela primeira vez (em segundos): no fim do período já pago. A Stripe exige 48 h de
 * antecedência; faltando menos, vai para 49 h à frente, e a diferença é cortesia. Em hora cheia, para o pedido
 * repetido em seguida ser igual ao primeiro.
 */
export function primeiraCobranca(pagoAte: Date, agora = Date.now()): number {
  const quando = Math.max(pagoAte.getTime(), agora + 49 * HORA_MS);
  return (Math.ceil(quando / HORA_MS) * HORA_MS) / 1000;
}

export async function abrirCheckoutDoPlano(p: PedidoDeCheckout): Promise<ResultadoDoCheckout> {
  // 1. posse
  const dona = await ehDonaDaLoja(p.shopId, p.userId);
  if (dona === "erro") return { tipo: "tentar_de_novo" };
  if (dona === "nao") return { tipo: "proibido" };

  // 2. ambiente (depois da posse: não revela a configuração a quem não é dono)
  let stripeEnv: StripeEnv;
  try {
    stripeEnv = ambienteStripe();
  } catch (e) {
    // mesma classificação da etapa do preço: só a falta de chave é
    // "indisponível"; ambiente inválido/ambíguo é configuração errada
    const falha = falhaDoPlanoAntesDaSessao(e);
    logger.error("[checkout] ambiente da Stripe mal configurado", {
      shopId: p.shopId,
      code: (e as { code?: string }).code ?? "STRIPE_ENV_INVALID",
    });
    return { tipo: falha === "indisponivel" ? "indisponivel" : "config_invalida" };
  }

  // 3. app nativo
  if (p.doAppNativo) return { tipo: "app_nativo" };

  // 4. Pix e assinatura em vigor: erro de leitura nunca libera a cobrança
  const { lojaTemPixPagavel } = await import("@/lib/financeiro/billing.server");
  const { pixEmDiaAte, assinaturaStripeEmVigor, pagoPorQuemSaiuAte } =
    await import("@/lib/financeiro/billing/subscription-state.server");
  try {
    if (await lojaTemPixPagavel(p.shopId)) return { tipo: "aguardando_pagamento" };
  } catch (e) {
    logger.error("[checkout] não conferiu o Pix da loja antes da Stripe", {
      shopId: p.shopId,
      erro: (e as Error).message,
    });
    return { tipo: "tentar_de_novo" };
  }
  let pagoAte: Date | null;
  try {
    if (await assinaturaStripeEmVigor(p.shopId, stripeEnv)) return { tipo: "ja_assinado" };
    pagoAte = await pagoPorQuemSaiuAte(p.shopId, stripeEnv, p.tier);
  } catch (e) {
    logger.error("[checkout] não conferiu a assinatura em vigor", {
      shopId: p.shopId,
      erro: (e as Error).message,
    });
    return { tipo: "tentar_de_novo" };
  }
  let pixAte: string | null;
  try {
    pixAte = (await pixEmDiaAte(p.shopId)) ?? null;
  } catch (e) {
    logger.error("[checkout] não conferiu se o Pix pago está em dia", {
      shopId: p.shopId,
      erro: (e as Error).message,
    });
    return { tipo: "tentar_de_novo" };
  }
  if (pixAte) return { tipo: "pix_em_dia", ate: pixAte };

  // 5. preço do catálogo, lista branca e conferência na Stripe
  const ciclo = cicloDoCatalogo(p.ciclo);
  const esperado = priceFor(p.tier, ciclo);
  if (!ALLOWED_PRICE_IDS.has(esperado.priceId)) return { tipo: "preco_inexistente" };

  let stripe: Stripe;
  let price: Stripe.Price;
  try {
    stripe = createStripeClient(stripeEnv);
    price = await stripe.prices.retrieve(esperado.priceId);
  } catch (e) {
    const falha = falhaDoPlanoAntesDaSessao(e);
    if (!falha) throw e;
    const detalhes = {
      falha,
      type: (e as { type?: string }).type,
      code: (e as { code?: string }).code,
      stripeEnv,
      shopId: p.shopId,
    };
    if (falha === "config_invalida") {
      logger.error("[checkout] Stripe recusou ou falhou antes da sessão", detalhes);
    } else {
      logger.warn("[checkout] Stripe recusou ou falhou antes da sessão", detalhes);
    }
    return { tipo: falha };
  }
  if (!price || price.active !== true || price.id !== esperado.priceId) {
    logger.error("[checkout] preço do catálogo inexistente ou inativo na Stripe", {
      price: esperado.priceId,
      stripeEnv,
    });
    return { tipo: "preco_inexistente" };
  }
  if (price.currency?.toLowerCase() !== "brl" || price.unit_amount !== esperado.amountCents) {
    const detalhe = `Divergência de preço para ${p.tier}/${ciclo}: catálogo ${esperado.amountCents} BRL-cents, Stripe ${price.unit_amount} ${price.currency}. Checkout bloqueado.`;
    logger.error("[checkout] valor da Stripe diferente do anunciado", { detalhe });
    return { tipo: "preco_divergente", detalhe };
  }
  // TEC-13: mesmo id, valor e moeda não bastam: o Price precisa ser do produto
  // do plano e ter a recorrência do ciclo vendido (mensal 1 mês, semestral 6
  // meses, anual 1 ano). Senão o cliente assinaria outra coisa pelo mesmo valor.
  const produtoEsperado = STRIPE_CATALOG[p.tier]?.productId;
  if (!produtoEsperado) return { tipo: "preco_inexistente" };
  const produto = typeof price.product === "string" ? price.product : price.product?.id;
  const recorrencia = recorrenciaDoCiclo(ciclo);
  if (
    produto !== produtoEsperado ||
    price.type !== "recurring" ||
    price.recurring?.interval !== recorrencia.interval ||
    price.recurring?.interval_count !== recorrencia.interval_count
  ) {
    const detalhe = `Price ${price.id} não corresponde a ${p.tier}/${ciclo}: produto ${produto ?? "?"} (esperado ${produtoEsperado}), recorrência ${price.recurring?.interval ?? "?"}/${price.recurring?.interval_count ?? "?"} (esperado ${recorrencia.interval}/${recorrencia.interval_count}). Checkout bloqueado.`;
    logger.error("[checkout] produto ou recorrência do Price diferente do plano", { detalhe });
    return { tipo: "preco_divergente", detalhe };
  }

  // 6. sessão (cartão + Pix Automático), com a intenção gravada
  const siteOrigin = origemDoCheckout();
  const metadata = {
    userId: p.userId,
    shop_id: p.shopId,
    plan: p.tier,
    cycle: ciclo,
    price_id: price.id,
  };
  const { criarSessaoCartaoEPix } = await import("@/lib/financeiro/billing/pix-automatico.server");
  let resultado: Awaited<ReturnType<typeof criarSessaoCartaoEPix>>;
  try {
    resultado = await criarSessaoCartaoEPix(
      stripe,
      {
        mode: "subscription",
        line_items: [{ price: price.id, quantity: 1 }],
        // ?loja= diz à tela de retorno qual loja foi paga; ?sessao= é o id da
        // sessão (a Stripe troca {CHECKOUT_SESSION_ID}), que o servidor confere
        // antes de a tela afirmar pagamento (confirmacao-do-checkout.functions.ts)
        success_url: `${siteOrigin}/app/pagamento/sucesso?loja=${encodeURIComponent(p.shopId)}&sessao={CHECKOUT_SESSION_ID}`,
        cancel_url: `${siteOrigin}/app/pagamento/falha`,
        client_reference_id: p.userId,
        subscription_data: {
          metadata,
          ...(pagoAte && { trial_end: primeiraCobranca(pagoAte) }),
        },
        metadata,
      },
      // cartão e Pix Automático (teto = valor do plano, ciclo do plano). Com a primeira cobrança marcada para depois,
      // só cartão: o Pix Automático nesse caso não foi provado na Stripe
      pagoAte ? null : opcoesCartaoEPix(ciclo, esperado.amountCents, nomeDoPlano(p.tier)),
      {
        caminho: p.caminho,
        loja: p.shopId,
        usuario: p.userId,
        preco: price.id,
        ambiente: stripeEnv,
      },
    );
  } catch (e) {
    // banco da intenção fora: nada foi criado na Stripe
    if ((e as Error).message === "CHECKOUT_INTENCAO_INDISPONIVEL")
      return { tipo: "tentar_de_novo" };
    throw e;
  }
  if (resultado.tipo === "ok") {
    // a loja pode ter trocado de dona enquanto a Stripe criava a sessão: quem saiu não recebe um link que a cobraria
    const ainda = await ehDonaDaLoja(p.shopId, p.userId);
    if (ainda === "erro") return { tipo: "tentar_de_novo" };
    if (ainda === "sim") return { tipo: "ok", url: resultado.url, id: resultado.id };
    await stripe.checkout.sessions.expire(resultado.id).catch((e: unknown) => {
      // sem o link ninguém paga, e a Stripe a encerra sozinha em 24 h
      logger.warn("[checkout] sessão de quem deixou de ser a dona não expirou agora", {
        shopId: p.shopId,
        code: (e as { code?: string }).code,
      });
    });
    return { tipo: "proibido" };
  }
  // "indisponivel" de criarSessaoCartaoEPix NÃO é falta de chave: é estado que
  // pede conferência (sessão concluída sem assinatura, assinatura sem término
  // confirmado, sessão gravada de outra conta Stripe). Nada é cobrado de novo
  // (a intenção da loja segue a mesma); aqui vira "tentar de novo".
  if (resultado.tipo === "indisponivel") return { tipo: "tentar_de_novo" };
  return { tipo: resultado.tipo };
}

/** Texto do aviso de Pix em dia (o mesmo nos dois caminhos). */
export function avisoDePixEmDia(ate: string | "sem_prazo"): string {
  return ate === "sem_prazo"
    ? "Seu plano pago por Pix está em dia. A nova assinatura fica disponível quando ele terminar."
    : `Seu plano pago por Pix vale até ${new Date(ate).toLocaleDateString("pt-BR", { timeZone: DEFAULT_TZ })}. Assine a partir dessa data.`;
}
