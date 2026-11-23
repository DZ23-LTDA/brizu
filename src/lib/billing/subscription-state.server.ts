import { logger } from "@/lib/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export type SubscriptionStatus = "active" | "past_due" | "canceled" | "unpaid" | "trialing";
export type BillingGateway = "stripe" | "woovi" | "manual";
export type BillingCycle = "monthly" | "sixMonth" | "yearly";

/**
 * Normaliza o ciclo vindo do banco (`shops.plan_cycle` é `text`) para o união
 * fechada usada aqui. Valor desconhecido cai em "monthly" — o ciclo mais curto,
 * que é o conservador: nunca estende validade de plano por engano.
 */
export function toBillingCycle(value: string | null | undefined): BillingCycle {
  if (value === "sixMonth") return "sixMonth";
  return value === "yearly" ? "yearly" : "monthly";
}

export interface SubscriptionUpdate {
  shopId: string;
  status: SubscriptionStatus;
  plan: string;
  cycle: BillingCycle;
  gateway: BillingGateway;
  expiresAt: string | null;
  gatewaySubscriptionId?: string | null;
  gatewayCustomerId?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Módulo centralizado para gerir o estado de assinatura dos tenants.
 * TODA alteração em shops.plan_status deve passar por aqui.
 */
export async function updateSubscriptionState(update: SubscriptionUpdate) {
  const {
    shopId,
    status,
    plan,
    cycle,
    gateway,
    expiresAt,
    gatewaySubscriptionId,
    gatewayCustomerId,
  } = update;

  // 1. Atualiza o espelho derivado na tabela principal shops
  const { data: updatedShop, error: shopError } = await supabaseAdmin
    .from("shops")
    .update({
      plan: plan,
      plan_status: status,
      plan_cycle: cycle,
      plan_expires_at: expiresAt,
      updated_at: new Date().toISOString(),
    })
    .eq("id", shopId)
    .select("id")
    .maybeSingle();

  if (shopError || !updatedShop) {
    logger.error("[billing] gravacao do estado da assinatura sem confirmacao");
    throw new Error("SUBSCRIPTION_STATE_PERSIST_FAILED");
  }

  // 2. Registra log de auditoria
  const { data: audit, error: auditError } = await supabaseAdmin
    .from("integration_logs")
    .insert({
      shop_id: shopId,
      provider: gateway,
      kind: "billing",
      event: "subscription_state_changed",
      status: status === "active" ? "ok" : "warn",
      payload: {
        status,
        plan,
        cycle,
        expiresAt,
        gatewaySubscriptionId,
        gatewayCustomerId,
        ...(update.metadata || {}),
      },
    })
    .select("id")
    .maybeSingle();
  if (auditError || !audit) {
    logger.error("[billing] auditoria da assinatura sem confirmacao");
    throw new Error("SUBSCRIPTION_AUDIT_PERSIST_FAILED");
  }

  return { success: true };
}

/**
 * Resolve o estado atual consolidado da assinatura de uma loja.
 */
export async function getConsolidatedSubscription(shopId: string) {
  const { data: shop } = await supabaseAdmin
    .from("shops")
    .select("plan, plan_status, plan_cycle, plan_expires_at")
    .eq("id", shopId)
    .single();

  return shop;
}
