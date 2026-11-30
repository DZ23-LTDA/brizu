import { DEFAULT_TZ } from "@/lib/datetime";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { ehPedidoDoApp } from "@/lib/app-nativo";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  ambienteStripe,
  createStripeClient,
  origemDoCheckout,
  type StripeEnv,
} from "@/lib/stripe.server";
import { ALLOWED_PRICE_IDS, type BillingCycle } from "@/data/stripe-catalog";
import { CICLOS_VENDIDOS, TIERS, cicloDoCatalogo, priceFor } from "@/lib/billing/catalog";
import { falhaAntesDaSessao, nomeDoPlano, opcoesCartaoEPix } from "@/lib/billing/pix-automatico";
import { logger } from "@/lib/logger";

const inputSchema = z.object({
  plan: z.enum(TIERS),
  // O site oferece mensal, semestral e anual — os três existem no catálogo Stripe.
  cycle: z.enum(CICLOS_VENDIDOS),

  shop_id: z.string().uuid(),
});

/**
 * Cria uma Stripe Checkout Session (assinatura recorrente, cartão ou Pix
 * Automático). Devolve URL para o front redirecionar. Quando a loja tem um Pix
 * pago ainda em dia, não cria sessão e devolve `aviso` (não é falha da Stripe:
 * o front NÃO oferece outro meio nesse caso).
 *
 * Segurança: o caller precisa ser dono da loja informada. Sem essa checagem,
 * qualquer usuário autenticado poderia vincular um checkout ao shop_id de
 * outra barbearia e alterar o estado de cobrança dela pelo webhook.
 *
 * Preço: o `price_id` vem do catálogo canônico (`@/data/stripe-catalog`), a mesma
 * fonte usada por DZ23 Barber e DZ23 Beleza. O cliente escolhe apenas plano e ciclo;
 * o identificador de preço e o valor são resolvidos aqui e conferidos contra a
 * allow-list antes de criar a sessão — o navegador nunca define quanto se cobra.
 */
export const createStripeCheckoutForPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => inputSchema.parse(d))
  .handler(async ({ data, context }) => {
    // Env lido dentro do handler: no Worker a injeção acontece por request.
    const siteOrigin = origemDoCheckout();
    // ambiente inválido/ambíguo (ErroConfigStripe): vira erro logo depois da
    // checagem de dono (abaixo), para não revelar a configuração a quem não é dono
    let ambienteResolvido: StripeEnv | null = null;
    let erroDoAmbiente: unknown = null;
    try {
      ambienteResolvido = ambienteStripe();
    } catch (e) {
      erroDoAmbiente = e;
    }

    const { data: isOwner, error: ownerError } = await context.supabase.rpc(
      "is_shop_primary_owner",
      {
        _shop_id: data.shop_id,
        _user_id: context.userId,
      },
    );
    if (ownerError || !isOwner) {
      throw new Error("forbidden");
    }
    // ambiente da Stripe inválido/ambíguo é configuração ERRADA, não ausência: erro
    // de verdade, antes de qualquer escolha de preço ou gravação. NUNCA
    // "indisponível" (liberaria outro meio de cobrança — risco de cobrar duas vezes)
    if (erroDoAmbiente || !ambienteResolvido) {
      const code = (erroDoAmbiente as { code?: string } | null)?.code ?? "STRIPE_ENV_INVALID";
      logger.error("[checkout] ambiente da Stripe mal configurado", { shopId: data.shop_id, code });
      throw new Error("STRIPE_CONFIG_INVALID");
    }
    // daqui para baixo o ambiente está provado (sem valor presumido)
    const stripeEnv: StripeEnv = ambienteResolvido;

    // regra das lojas: o app nativo não vende planos (src/lib/app-nativo.ts)
    if (ehPedidoDoApp(getRequest().headers.get("user-agent"))) {
      return { url: null, id: null, aviso: null, falha: "indisponivel" as const };
    }

    // Pix em dia: o cartão não mudaria o plano até o Pix acabar — não cobra
    const { pixEmDiaAte, assinaturaStripeEmVigor } =
      await import("@/lib/billing/subscription-state.server");
    const { lojaTemPixPagavel } = await import("@/lib/quest/billing.server");
    // Pix (Woovi) emitido antes da troca de meio e ainda pagável: aguarda
    try {
      if (await lojaTemPixPagavel(data.shop_id)) {
        return { url: null, id: null, aviso: null, falha: "aguardando_pagamento" as const };
      }
    } catch (e) {
      logger.error("[checkout] não conferiu o Pix da loja antes da Stripe", {
        shopId: data.shop_id,
        erro: (e as Error).message,
      });
      return { url: null, id: null, aviso: null, falha: "tentar_de_novo" as const };
    }
    // já assina (qualquer plano): troca é pelo portal, não por um checkout novo
    let jaAssina: boolean;
    try {
      jaAssina = await assinaturaStripeEmVigor(data.shop_id, stripeEnv);
    } catch {
      return { url: null, id: null, aviso: null, falha: "tentar_de_novo" as const };
    }
    if (jaAssina) {
      return { url: null, id: null, aviso: null, falha: "ja_assinado" as const };
    }
    const pixAte = await pixEmDiaAte(data.shop_id);
    if (pixAte) {
      return {
        url: null,
        id: null,
        aviso:
          pixAte === "sem_prazo"
            ? "Seu plano pago por Pix está em dia. A nova assinatura fica disponível quando ele terminar."
            : `Seu plano pago por Pix vale até ${new Date(pixAte).toLocaleDateString("pt-BR", { timeZone: DEFAULT_TZ })}. Assine a partir dessa data.`,
        falha: null,
      };
    }

    const cycle: BillingCycle = cicloDoCatalogo(data.cycle);
    const expected = priceFor(data.plan, cycle);

    // Allow-list: nenhum price_id fora do catálogo pode chegar à Stripe.
    if (!ALLOWED_PRICE_IDS.has(expected.priceId)) {
      throw new Error("Plano indisponível para contratação.");
    }

    // Stripe fora do ar/sem configuração ANTES de criar sessão = pode oferecer
    // "indisponível". Erros de regra (preço, plano) seguem como erro real.
    let stripe: ReturnType<typeof createStripeClient>;
    let price: Awaited<ReturnType<ReturnType<typeof createStripeClient>["prices"]["retrieve"]>>;
    try {
      stripe = createStripeClient(stripeEnv);
      price = await stripe.prices.retrieve(expected.priceId);
    } catch (e) {
      // só indisponibilidade real vira "indisponível"; o resto é erro de verdade
      const falha = falhaAntesDaSessao(e);
      if (!falha) {
        const t = (e as { type?: string }).type;
        if (t === "StripeAuthenticationError" || t === "StripePermissionError") {
          const { logger } = await import("@/lib/logger");
          logger.error("[checkout] credencial da Stripe recusada ao ler o preço", {
            stripeEnv,
            shopId: data.shop_id,
          });
        }
        throw e;
      }
      const { logger } = await import("@/lib/logger");
      const tipoErro = (e as { type?: string }).type;
      // credencial inválida/sem permissão é configuração quebrada: alerta
      const credencial =
        tipoErro === "StripeAuthenticationError" || tipoErro === "StripePermissionError";
      (credencial ? logger.error : logger.warn)("[checkout] Stripe indisponível antes da sessão", {
        type: tipoErro,
        stripeEnv,
        shopId: data.shop_id,
      });
      return { url: null, id: null, aviso: null, falha };
    }
    if (!price || price.active !== true || price.id !== expected.priceId) {
      throw new Error(
        `Price ${expected.priceId} inexistente ou inativo na Stripe (${stripeEnv}). Verifique o catálogo antes de vender.`,
      );
    }

    // Conferência de integridade: se a Stripe cobra valor diferente do anunciado no
    // site, falhamos fechado em vez de cobrar um valor que o cliente não viu.
    if (price.currency?.toLowerCase() !== "brl" || price.unit_amount !== expected.amountCents) {
      throw new Error(
        `Divergência de preço para ${data.plan}/${cycle}: catálogo ${expected.amountCents} BRL-cents, Stripe ${price.unit_amount} ${price.currency}. Checkout bloqueado.`,
      );
    }

    const metadata = {
      userId: context.userId,
      shop_id: data.shop_id,
      plan: data.plan,
      cycle,
      price_id: expected.priceId,
    };
    // parte só do servidor (grava a intenção no banco), carregada aqui dentro
    const { criarSessaoCartaoEPix } = await import("@/lib/billing/pix-automatico.server");
    let resultado: Awaited<ReturnType<typeof criarSessaoCartaoEPix>>;
    try {
      resultado = await criarSessaoCartaoEPix(
        stripe,
        {
          mode: "subscription",
          line_items: [{ price: price.id, quantity: 1 }],
          success_url: `${siteOrigin}/app/pagamento/sucesso`,
          cancel_url: `${siteOrigin}/app/pagamento/falha`,
          client_reference_id: context.userId,
          subscription_data: { metadata },
          metadata,
        },
        // cartão e Pix Automático (teto = valor do plano, ciclo do plano)
        opcoesCartaoEPix(cycle, expected.amountCents, nomeDoPlano(data.plan)),
        {
          caminho: "app",
          loja: data.shop_id,
          usuario: context.userId,
          preco: expected.priceId,
          ambiente: stripeEnv,
        },
      );
    } catch (e) {
      // banco da intenção fora: nada foi criado na Stripe — tente de novo
      if ((e as Error).message === "CHECKOUT_INTENCAO_INDISPONIVEL") {
        return { url: null, id: null, aviso: null, falha: "tentar_de_novo" as const };
      }
      throw e;
    }
    if (resultado.tipo === "ok") {
      return { url: resultado.url, id: resultado.id, aviso: null, falha: null };
    }
    return { url: null, id: null, aviso: null, falha: resultado.tipo };
  });
