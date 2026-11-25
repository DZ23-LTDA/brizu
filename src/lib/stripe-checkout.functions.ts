import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { createStripeClient, type StripeEnv } from "@/lib/stripe.server";
import { ALLOWED_PRICE_IDS, priceFor, type BillingCycle } from "@/data/stripe-catalog";

const inputSchema = z.object({
  plan: z.enum(["starter", "pro", "premium", "enterprise"]),
  // O site oferece mensal, semestral e anual — os três existem no catálogo Stripe.
  cycle: z.enum(["monthly", "sixMonth", "yearly"]),

  shop_id: z.string().uuid(),
});

/**
 * Cria uma Stripe Checkout Session (assinatura recorrente, cartão).
 * Devolve URL para o front redirecionar.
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
  .inputValidator((d: unknown) => inputSchema.parse(d))
  .handler(async ({ data, context }) => {
    // Env lido dentro do handler: no Worker a injeção acontece por request.
    const siteOrigin = process.env["SITE_ORIGIN"] ?? "https://brizu.com.br";
    const stripeEnv: StripeEnv =
      (process.env["STRIPE_ENV"] as StripeEnv | undefined) ??
      (process.env["STRIPE_LIVE_API_KEY"] ? "live" : "sandbox");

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

    // Pix em dia: o cartão não mudaria o plano até o Pix acabar — não cobra
    const { pixEmDiaAte } = await import("@/lib/billing/subscription-state.server");
    const pixAte = await pixEmDiaAte(data.shop_id);
    if (pixAte) {
      throw new Error(
        pixAte === "sem_prazo"
          ? "Seu plano pago por Pix está em dia. A assinatura no cartão fica disponível quando ele terminar."
          : `Seu plano pago por Pix vale até ${new Date(pixAte).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}. Assine no cartão a partir dessa data.`,
      );
    }

    const cycle: BillingCycle = data.cycle === "yearly" ? "annual" : data.cycle;
    const expected = priceFor(data.plan, cycle);

    // Allow-list: nenhum price_id fora do catálogo pode chegar à Stripe.
    if (!ALLOWED_PRICE_IDS.has(expected.priceId)) {
      throw new Error("Plano indisponível para contratação.");
    }

    const stripe = createStripeClient(stripeEnv);

    const price = await stripe.prices.retrieve(expected.priceId);
    if (!price || price.active !== true) {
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

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: price.id, quantity: 1 }],
      success_url: `${siteOrigin}/app/pagamento/sucesso`,
      cancel_url: `${siteOrigin}/app/pagamento/falha`,
      client_reference_id: context.userId,
      subscription_data: {
        metadata: {
          userId: context.userId,
          shop_id: data.shop_id,
          plan: data.plan,
          cycle,
          price_id: expected.priceId,
        },
      },
      metadata: {
        userId: context.userId,
        shop_id: data.shop_id,
        plan: data.plan,
        cycle,
        price_id: expected.priceId,
      },
    });

    return { url: session.url ?? null, id: session.id };
  });
