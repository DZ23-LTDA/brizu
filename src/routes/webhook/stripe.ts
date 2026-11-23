import { logger } from "@/lib/logger";
/**
 * Webhook Stripe (cartão) — endpoint público fixo.
 *
 * URL de produção: https://www.dz23barber.com.br/webhook/stripe?env=live
 * URL sandbox:     https://www.dz23barber.com.br/webhook/stripe?env=sandbox
 *
 * Eventos escutados:
 *   - customer.subscription.created
 *   - customer.subscription.updated
 *   - customer.subscription.deleted
 *   - invoice.payment_succeeded
 *   - invoice.payment_failed
 */
import { createFileRoute } from "@tanstack/react-router";
import type Stripe from "stripe";
import { type StripeEnv, verifyWebhook } from "@/lib/stripe.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";

type TablesInsert<T extends keyof Database["public"]["Tables"]> =
  Database["public"]["Tables"][T]["Insert"];
import {
  updateSubscriptionState,
  type SubscriptionStatus,
} from "@/lib/billing/subscription-state.server";
import { tierFromPriceId } from "@/lib/plans";
import { resolvePriceId as planFromPriceId } from "@/data/stripe-catalog";

function resolvePriceId(item: Stripe.SubscriptionItem | undefined): string | undefined {
  const price = item?.price;
  if (!price) return undefined;
  return price.lookup_key ?? price.metadata?.lovable_external_id ?? price.id;
}

type SubscriptionPeriodLegacy = {
  current_period_start?: number | null;
  current_period_end?: number | null;
};

function getPeriod(sub: Stripe.Subscription, item: Stripe.SubscriptionItem | undefined) {
  const subLegacy = sub as unknown as SubscriptionPeriodLegacy;
  const itemLegacy = item as unknown as SubscriptionPeriodLegacy | undefined;
  return {
    periodStart: itemLegacy?.current_period_start ?? subLegacy.current_period_start ?? null,
    periodEnd: itemLegacy?.current_period_end ?? subLegacy.current_period_end ?? null,
  };
}

async function syncSubscription(sub: Stripe.Subscription, env: StripeEnv, eventId: string) {
  // 1. Deduplicação por event_id
  const { data: existingEvent } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("id")
    .eq("event_id", eventId)
    .maybeSingle();

  if (existingEvent) return;

  const item = sub.items?.data?.[0];
  const { periodStart, periodEnd } = getPeriod(sub, item);
  const priceId = resolvePriceId(item) ?? "";
  const planTier = tierFromPriceId(priceId) || "starter";
  // Ciclo REAL derivado do price_id (catálogo), não fixo. O Core e o espelho local
  // suportam mensal, semestral e anual; não converter semestral para anual, pois
  // isso perde a periodicidade contratada.
  const _catCycle = planFromPriceId(priceId)?.cycle;
  const stateCycle: "monthly" | "sixMonth" | "yearly" =
    _catCycle === "annual" ? "yearly" : (_catCycle ?? "monthly");

  // 2. Resolve shop_id via metadata ou lookup
  let shopId: string | undefined = sub.metadata?.shopId;
  if (!shopId && sub.metadata?.userId) {
    const { data: shop } = await supabaseAdmin
      .from("shops")
      .select("id")
      .eq("owner_id", sub.metadata.userId)
      .maybeSingle();
    shopId = shop?.id;
  }

  // 3. Grava no espelho stripe_subscriptions.
  //
  // `stripe_subscriptions.user_id` é NOT NULL. O código anterior passava
  // `sub.metadata?.userId || null` atrás de um `insertData: any`: quando a
  // assinatura não trazia `userId` no metadata, o upsert era recusado pelo banco
  // — e o erro nem era lido. A assinatura simplesmente não aparecia no espelho.
  const userId = sub.metadata?.userId;
  if (!userId) {
    logger.error(`[webhook/stripe] assinatura ${sub.id} sem metadata.userId — espelho não gravado`);
  }

  const insertData: TablesInsert<"stripe_subscriptions"> | null = userId
    ? {
        shop_id: shopId || null,
        user_id: userId,
        stripe_subscription_id: sub.id,
        stripe_customer_id:
          typeof sub.customer === "string" ? sub.customer : (sub.customer?.id ?? ""),
        product_id: (typeof item?.price?.product === "string" ? item.price.product : null) ?? "",
        price_id: priceId,
        status: sub.status,
        current_period_start: periodStart ? new Date(periodStart * 1000).toISOString() : null,
        current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
        cancel_at_period_end: sub.cancel_at_period_end || false,
        environment: env,
        event_id: eventId,
        updated_at: new Date().toISOString(),
      }
    : null;

  if (insertData) {
    const { error: mirrorError } = await supabaseAdmin
      .from("stripe_subscriptions")
      .upsert(insertData, { onConflict: "stripe_subscription_id" });
    // Falha de espelho não pode passar em silêncio: é o que permite reconciliar
    // cobrança depois.
    if (mirrorError) {
      logger.error(`[webhook/stripe] falha ao espelhar ${sub.id}: ${mirrorError.message}`);
    }
  }

  // 4. Se tiver shopId, sincroniza via Motor de Estado
  if (shopId) {
    let status: SubscriptionStatus = "active";
    if (sub.status === "past_due") status = "past_due";
    if (sub.status === "canceled") status = "canceled";
    if (sub.status === "incomplete_expired") status = "canceled";
    if (sub.status === "unpaid") status = "unpaid";

    await updateSubscriptionState({
      shopId,
      status,
      plan: planTier,
      cycle: stateCycle,
      gateway: "stripe",
      expiresAt: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
      gatewaySubscriptionId: sub.id,
      metadata: { eventId, status: sub.status },
    });
  }
}

async function handleWebhook(req: Request, env: StripeEnv) {
  const event = await verifyWebhook(req, env);
  const eventId = `stripe_${event.id}`;

  switch (event.type) {
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "invoice.payment_succeeded":
    case "invoice.payment_failed": {
      const stripeClient = (await import("@/lib/stripe.server")).createStripeClient(env);
      // `Invoice.subscription` existe na versão da API em uso, mas foi removido
      // dos tipos do SDK. Declarado explicitamente em vez de apagado com `any`.
      const invoice = event.data.object as Stripe.Invoice & {
        subscription?: string | Stripe.Subscription | null;
      };
      const subscriptionRef = invoice.subscription;
      const sub =
        typeof subscriptionRef === "string"
          ? await stripeClient.subscriptions.retrieve(subscriptionRef)
          : (subscriptionRef ?? (event.data.object as unknown as Stripe.Subscription));
      await syncSubscription(sub, env, eventId);
      break;
    }

    default:
      break;
  }
}

export const Route = createFileRoute("/webhook/stripe")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const rawEnv = new URL(request.url).searchParams.get("env");
        if (rawEnv !== "sandbox" && rawEnv !== "live") {
          // Antes isto respondia 200 {"received":true,"ignored":"invalid env"}.
          // Nao era falha de seguranca — nada era processado — mas era pior de
          // outro jeito: um endpoint cadastrado na Stripe SEM o `?env=` recebia
          // 200 para sempre. A Stripe marca como entregue, para de tentar, e
          // TODO evento de pagamento e descartado em silencio. Ninguem descobre
          // ate faltar dinheiro no relatorio.
          //
          // Com 400 a Stripe retenta e a configuracao errada aparece no painel
          // dela como falha de entrega, que e onde quem configurou vai olhar.
          logger.error(
            "[webhook/stripe] chamada sem `?env=sandbox|live` — evento recusado. " +
              "Verifique a URL cadastrada no painel da Stripe.",
            { env: rawEnv },
          );
          return new Response("Missing or invalid `env` query param", { status: 400 });
        }
        try {
          await handleWebhook(request, rawEnv as StripeEnv);
          return Response.json({ received: true });
        } catch (e) {
          logger.error("[webhook/stripe] error:", e);
          return new Response("Webhook error", { status: 400 });
        }
      },
    },
  },
});
