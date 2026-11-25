/**
 * Quest — Billing server-side (§15 Stripe + §16 Woovi/PIX).
 *
 * - Nenhum price_id/product_id/API key trafega para o frontend: o planCode é
 *   resolvido no servidor em lookup_key do Stripe.
 * - Status de assinatura só muda via webhook assinado (§15), nunca pelo
 *   retorno do browser.
 * - PIX: correlationID único (idempotência real), charge persistida em
 *   pix_charges, reconciliação via webhook Woovi autenticado.
 */
import Stripe from "stripe";
import { logger } from "@/lib/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { PLANS, type PlanTier } from "@/lib/plans";
import { priceFor } from "@/data/stripe-catalog";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do
// Supabase. Client sem tipagem para as tabelas novas — o contrato de
// colunas é garantido pela migration + rehearsal.

import type {
  BillingPlanOption,
  BillingSubscriptionSummary,
  PaymentStatus,
  PixChargeSummary,
} from "@/lib/contracts/billing.contract";

/* --------------------------------- plans -------------------------------- */

const PLAN_TIERS: PlanTier[] = ["starter", "pro", "premium", "enterprise"];

export function parsePlanCode(planCode: string): {
  tier: PlanTier;
  cycle: "monthly" | "sixMonth" | "yearly";
} {
  const m = /^(starter|pro|premium|enterprise)_(monthly|sixMonth|yearly)$/.exec(planCode);
  if (!m) throw new Error("INVALID_PLAN_CODE");
  return { tier: m[1] as PlanTier, cycle: m[2] as "monthly" | "sixMonth" | "yearly" };
}

export function listPlans(): BillingPlanOption[] {
  const options: BillingPlanOption[] = [];
  for (const tier of PLAN_TIERS) {
    const plan = PLANS[tier];
    if (!plan) continue;
    options.push({
      planCode: `${tier}_monthly`,
      name: `${plan.name} (mensal)`,
      amountCents: Math.round(plan.monthlyAmount * 100),
      interval: "month",
      methods: ["CARD_SUBSCRIPTION", "PIX"],
    });
    options.push({
      planCode: `${tier}_yearly`,
      name: `${plan.name} (anual)`,
      // valor do catálogo (antes: calculado por desconto arredondado); Pix
      // liberado também no anual (decisão do dono, 2026-11-25)
      amountCents: priceFor(tier, "annual").amountCents,
      interval: "year",
      methods: ["CARD_SUBSCRIPTION", "PIX"],
    });
    options.push({
      planCode: `${tier}_sixMonth`,
      name: `${plan.name} (semestral)`,
      amountCents: Math.round(priceFor(tier, "sixMonth").amountCents),
      interval: "sixMonth",
      methods: ["CARD_SUBSCRIPTION", "PIX"],
    });
  }
  return options;
}

/* ------------------------------- Stripe --------------------------------- */

function stripeConfig() {
  const env =
    (process.env["STRIPE_ENV"] as "sandbox" | "live" | undefined) ??
    (process.env["STRIPE_LIVE_API_KEY"] ? "live" : "sandbox");
  return { env };
}

const STRIPE_STATUS_MAP: Record<string, PaymentStatus> = {
  active: "paid",
  trialing: "pending",
  past_due: "past_due",
  unpaid: "past_due",
  paused: "pending",
  canceled: "cancelled",
  incomplete: "pending",
  incomplete_expired: "failed",
};

export async function getSubscriptionSummary(shopId: string): Promise<BillingSubscriptionSummary> {
  const empty: BillingSubscriptionSummary = {
    shopId,
    method: null,
    status: null,
    planCode: null,
    currentPeriodEnd: null,
    gateway: null,
  };

  const { data: sub } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("status, price_id, current_period_end")
    .eq("shop_id", shopId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (sub) {
    // price_id aqui é lookup_key (ex.: pro_monthly) — vira planCode direto.
    return {
      shopId,
      method: "CARD_SUBSCRIPTION",
      status: STRIPE_STATUS_MAP[sub.status] ?? "pending",
      planCode: sub.price_id,
      currentPeriodEnd: sub.current_period_end,
      gateway: "STRIPE",
    };
  }

  // Fallback: assinatura via PIX (última cobrança paga).
  const { data: pix } = await supabaseAdmin
    .from("pix_charges")
    .select("plan_code, paid_at")
    .eq("shop_id", shopId)
    .eq("status", "paid")
    .order("paid_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (pix) {
    const row = pix as { plan_code: string; paid_at: string | null };
    return {
      shopId,
      method: "PIX",
      status: "paid",
      planCode: row.plan_code,
      currentPeriodEnd: null,
      gateway: "WOOVI",
    };
  }
  return empty;
}

export async function createStripeCheckout(
  shopId: string,
  planCode: string,
  userId: string,
): Promise<{ checkoutUrl: string }> {
  const { tier, cycle } = parsePlanCode(planCode);
  // Pix em dia: o cartão não mudaria o plano até o Pix acabar — não cobra
  const { pixEmDiaAte } = await import("@/lib/billing/subscription-state.server");
  if (await pixEmDiaAte(shopId)) throw new Error("PIX_EM_DIA");
  const { createStripeClient } = await import("@/lib/stripe.server");
  const { env } = stripeConfig();

  let stripe: Stripe;
  try {
    stripe = createStripeClient(env);
  } catch {
    throw new Error("STRIPE_NOT_CONFIGURED");
  }

  const lookupKey = `${tier}_${cycle}`;
  const prices = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  const price = prices.data[0];
  if (!price) throw new Error("PRICE_NOT_FOUND");

  const siteOrigin = process.env["SITE_ORIGIN"] ?? "https://brizu.com.br";
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: price.id, quantity: 1 }],
    success_url: `${siteOrigin}/app/pagamento/sucesso`,
    cancel_url: `${siteOrigin}/app/pagamento/falha`,
    client_reference_id: userId,
    subscription_data: { metadata: { userId, shop_id: shopId, plan: tier, cycle } },
    metadata: { userId, shop_id: shopId, plan: tier, cycle },
  });
  if (!session.url) throw new Error("CHECKOUT_URL_MISSING");
  return { checkoutUrl: session.url };
}

export async function openStripePortal(shopId: string): Promise<{ portalUrl: string }> {
  const { createStripeClient } = await import("@/lib/stripe.server");
  const { env } = stripeConfig();

  let stripe: Stripe;
  try {
    stripe = createStripeClient(env);
  } catch {
    throw new Error("STRIPE_NOT_CONFIGURED");
  }

  let customerId: string | null = null;
  const { data: sub } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("stripe_customer_id")
    .eq("shop_id", shopId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  customerId = sub?.stripe_customer_id ?? null;

  if (!customerId) {
    const { data: shop } = await supabaseAdmin
      .from("shops")
      .select("name")
      .eq("id", shopId)
      .maybeSingle();
    if (!customerId) {
      const customer = await stripe.customers.create({
        metadata: { shop_id: shopId },
        name: (shop?.name as string | undefined) ?? undefined,
      });
      customerId = customer.id;
      // Persistência do customer: tabela stripe_subscriptions (a única com a coluna).
      const { error: custErr } = await supabaseAdmin
        .from("stripe_subscriptions")
        .update({ stripe_customer_id: customerId })
        .eq("shop_id", shopId);
      // O customer JÁ existe na Stripe. Sem gravar o id, a próxima chamada cria
      // OUTRO para a mesma loja, e o histórico de cobrança se parte em dois
      // clientes distintos no painel.
      if (custErr) {
        logger.error("[billing] stripe customer criado mas id não persistido", custErr, {
          shopId,
          customerId,
        });
      }
    }
  }

  const siteOrigin = process.env["SITE_ORIGIN"] ?? "https://brizu.com.br";
  const portal = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${siteOrigin}/app/configuracoes`,
  });
  return { portalUrl: portal.url };
}

/* ----------------------------- Woovi / PIX ------------------------------ */

function wooviConfig(): { appId: string } {
  const appId = process.env.WOOVI_APP_ID?.trim();
  if (!appId) throw new Error("WOOVI_NOT_CONFIGURED");
  return { appId };
}

interface WooviChargeResponse {
  charge?: {
    correlationID?: string;
    globalID?: string;
    id?: string;
    qrCodeImage?: string;
    brCode?: string;
    status?: string;
    expiresIn?: number;
  };
  errors?: Array<{ message?: string }>;
}

function mapWooviStatus(status: string | undefined): PaymentStatus {
  switch ((status ?? "").toUpperCase()) {
    case "COMPLETED":
      return "paid";
    case "ACTIVE":
      return "pending";
    case "EXPIRED":
      return "cancelled";
    case "FAILED":
      return "failed";
    case "REFUNDED":
      return "refunded";
    default:
      return "pending";
  }
}

export async function createPixCharge(
  shopId: string,
  planCode: string,
  idempotencyKey: string,
): Promise<PixChargeSummary> {
  const plan = listPlans().find((p) => p.planCode === planCode);
  if (!plan || !plan.methods.includes("PIX")) throw new Error("INVALID_PLAN_CODE");
  const { appId } = wooviConfig();

  // correlationID determinístico por (tenant, plano, chave): cobrança
  // duplicada com a mesma chave retorna a charge existente (idempotência).
  const correlationID = `dz23-${shopId}-${planCode}-${idempotencyKey}`.slice(0, 200);

  const { data: existing } = await supabaseAdmin
    .from("pix_charges")
    .select("id, status, amount_cents, br_code, qr_code_image, expires_at, gateway_charge_id")
    .eq("correlation_id", correlationID)
    .maybeSingle();
  if (existing) return toPixSummary(existing as PixChargeRow);

  const res = await fetch("https://api.woovi.com/api/v1/charge", {
    method: "POST",
    headers: { Authorization: appId, "Content-Type": "application/json" },
    body: JSON.stringify({ correlationID, value: plan.amountCents }),
    signal: AbortSignal.timeout(20000),
  });
  const data = (await res.json().catch(() => null)) as WooviChargeResponse | null;
  if (!res.ok || !data?.charge?.brCode) {
    logger.error("[quest.billing] woovi charge failed", { shopId, status: res.status });
    throw new Error("WOOVI_CHARGE_FAILED");
  }
  const charge = data.charge;

  const insert = {
    shop_id: shopId,
    plan_code: planCode,
    amount_cents: plan.amountCents,
    correlation_id: correlationID,
    gateway_charge_id: charge.globalID ?? charge.correlationID ?? charge.id ?? correlationID,
    status: mapWooviStatus(charge.status),
    br_code: charge.brCode ?? null,
    qr_code_image: charge.qrCodeImage ?? null,
    expires_at: charge.expiresIn
      ? new Date(Date.now() + charge.expiresIn * 1000).toISOString()
      : null,
  };
  const { data: row, error } = await supabaseAdmin
    .from("pix_charges")
    .insert(insert)
    .select("id, status, amount_cents, br_code, qr_code_image, expires_at, gateway_charge_id")
    .single();
  if (error || !row) throw new Error("PIX_PERSIST_FAILED");
  return toPixSummary(row as PixChargeRow);
}

interface PixChargeRow {
  id: string;
  status: string;
  amount_cents: number;
  br_code: string | null;
  qr_code_image: string | null;
  expires_at: string | null;
  gateway_charge_id: string | null;
}

function toPixSummary(row: PixChargeRow): PixChargeSummary {
  return {
    chargeId: row.id,
    status: row.status as PaymentStatus,
    amountCents: row.amount_cents,
    brCode: row.br_code,
    qrCodeImage: row.qr_code_image,
    expiresAt: row.expires_at,
  };
}

export async function getPixChargeWithTenant(
  chargeId: string,
): Promise<(PixChargeSummary & { shopId: string }) | null> {
  const isUuid = /^[0-9a-f-]{36}$/i.test(chargeId);
  const query = supabaseAdmin
    .from("pix_charges")
    .select(
      "id, shop_id, status, amount_cents, br_code, qr_code_image, expires_at, gateway_charge_id",
    );
  const { data } = await (
    isUuid ? query.eq("id", chargeId) : query.eq("gateway_charge_id", chargeId)
  ).maybeSingle();
  if (!data) return null;
  const row = data as PixChargeRow & { shop_id: string };
  return { ...toPixSummary(row), shopId: row.shop_id };
}

/** Aplica uma atualização de status vinda do webhook Woovi (autenticado). */
export async function applyWooviWebhook(payload: {
  correlationID?: string;
  chargeID?: string;
  status?: string;
}): Promise<{ applied: boolean; reason?: string }> {
  const status = mapWooviStatus(payload.status);
  const base = supabaseAdmin.from("pix_charges").select("id, status, shop_id, plan_code").limit(1);
  const selector = payload.correlationID
    ? base.eq("correlation_id", payload.correlationID)
    : payload.chargeID
      ? base.eq("gateway_charge_id", payload.chargeID)
      : null;
  if (!selector) return { applied: false, reason: "missing_identifier" };

  const { data: rows, error: lookupError } = await selector;
  if (lookupError) throw new Error("PIX_CHARGE_LOOKUP_FAILED");
  const existing = (rows ?? [])[0] as
    | { id: string; status: string; shop_id: string; plan_code: string }
    | undefined;
  if (!existing) return { applied: false, reason: "unknown_charge" };
  if (existing.status === status) return { applied: false, reason: "no_change" };

  const { data: updatedCharge, error: chargeErr } = await supabaseAdmin
    .from("pix_charges")
    .update({
      status,
      updated_at: new Date().toISOString(),
      ...(status === "paid" ? { paid_at: new Date().toISOString() } : {}),
    })
    .eq("id", existing.id)
    .select("id")
    .maybeSingle();
  // Este é o webhook que confirma o Pix da ASSINATURA. Falhar calado aqui
  // significa cliente que pagou e continua constando como não pago.
  if (chargeErr || !updatedCharge) {
    logger.error("[billing] status do Pix da assinatura sem confirmacao");
    throw new Error("PIX_CHARGE_UPDATE_FAILED");
  }

  // Marcar a cobranca como paga nao ativava plano nenhum: so o Stripe chamava
  // updateSubscriptionState. Quem pagasse o plano por Pix era cobrado e
  // continuava sem acesso. A ativacao acontece aqui, no unico ponto por onde
  // o status de uma charge Woovi pode mudar (webhook e reconciliacao).
  if (status === "paid") {
    await activateShopFromPixCharge(existing.shop_id, existing.plan_code);
  }

  return { applied: true };
}

/**
 * Ativa (ou renova) a assinatura do tenant a partir de uma cobranca Pix paga.
 * Pix e pagamento avulso, nao assinatura recorrente: cada pagamento estende a
 * validade a partir de agora.
 */
async function activateShopFromPixCharge(shopId: string, planCode: string): Promise<void> {
  let tier: PlanTier;
  let cycle: "monthly" | "sixMonth" | "yearly";
  try {
    ({ tier, cycle } = parsePlanCode(planCode));
  } catch {
    logger.error("[quest.billing] pix pago com plan_code invalido", { shopId, planCode });
    return;
  }

  const days = cycle === "yearly" ? 366 : cycle === "sixMonth" ? 183 : 31;
  const { updateSubscriptionState } = await import("@/lib/billing/subscription-state.server");
  await updateSubscriptionState({
    shopId,
    status: "active",
    plan: tier,
    cycle,
    gateway: "woovi",
    expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
    metadata: { source: "pix", planCode },
  });
}

/**
 * Varredura de reconciliacao: pergunta a Woovi o estado real das cobrancas que
 * seguem pendentes e aplica a mesma transicao do webhook. Existe porque webhook
 * se perde -- sem isto o Pix seria "confia no callback e reza".
 */
export async function reconcilePendingPixCharges(sinceHours = 72): Promise<{
  checked: number;
  updated: number;
  failed: number;
}> {
  const { appId } = wooviConfig();
  const since = new Date(Date.now() - sinceHours * 3600 * 1000).toISOString();

  const { data: pending, error: pendingError } = await supabaseAdmin
    .from("pix_charges")
    .select("id, correlation_id, gateway_charge_id")
    .eq("status", "pending")
    .gte("created_at", since)
    .limit(200);
  if (pendingError) throw new Error("PIX_RECONCILE_QUERY_FAILED");

  const rows = (pending ?? []) as Array<{
    id: string;
    correlation_id: string | null;
    gateway_charge_id: string | null;
  }>;

  let updated = 0;
  let failed = 0;
  for (const row of rows) {
    const ref = row.gateway_charge_id ?? row.correlation_id;
    if (!ref) {
      failed++;
      continue;
    }
    try {
      const res = await fetch(`https://api.woovi.com/api/v1/charge/${encodeURIComponent(ref)}`, {
        headers: { Authorization: appId },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error("PIX_RECONCILE_PROVIDER_FAILED");
      const data = (await res.json().catch(() => null)) as WooviChargeResponse | null;
      const status = data?.charge?.status;
      if (
        !status ||
        !["COMPLETED", "ACTIVE", "EXPIRED", "FAILED", "REFUNDED"].includes(status.toUpperCase())
      ) {
        throw new Error("PIX_RECONCILE_PROVIDER_RESPONSE_INVALID");
      }
      const applied = await applyWooviWebhook({
        chargeID: row.gateway_charge_id ?? undefined,
        correlationID: row.gateway_charge_id ? undefined : (row.correlation_id ?? undefined),
        status,
      });
      if (applied.applied) updated++;
      else if (applied.reason !== "no_change") failed++;
    } catch {
      failed++;
      logger.error("[quest.billing] reconciliacao Pix incompleta para uma cobranca");
    }
  }

  return { checked: rows.length, updated, failed };
}
