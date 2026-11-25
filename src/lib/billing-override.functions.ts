import { logger } from "@/lib/logger";
import type { Database } from "@/integrations/supabase/types";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type Source = "stripe" | "pix" | "cash" | "manual" | "partner" | "lifetime" | "trial";
export type Action =
  | "grant"
  | "block"
  | "change_plan"
  | "trial"
  | "courtesy"
  | "lifetime"
  | "renew"
  | "cancel";

import type { TypedSupabase } from "@/lib/platform-auth.server";

async function assertSuperAdmin(ctx: { supabase: TypedSupabase; userId: string }) {
  const { data, error } = await ctx.supabase.rpc("has_role", {
    _user_id: ctx.userId,
    _role: "super_admin",
  });
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden: super_admin required");
}

export const listOverrides = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { data, error } = await context.supabase
      .from("subscription_overrides")
      .select("*, shops:shop_id(id,name,slug,plan,plan_status)")
      .order("granted_at", { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message);
    return { items: data ?? [] };
  });

export const listShopsForBilling = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { data, error } = await context.supabase
      .from("shops")
      .select("id,name,slug,plan,plan_status,created_at")
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message);
    return { items: data ?? [] };
  });

export const createOverride = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      shop_id: string;
      new_plan: string;
      source: Source;
      action: Action;
      reason?: string;
      amount_cents?: number;
      expires_at?: string | null;
    }) => d,
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);

    // Override, estado da loja e auditoria numa transação só no banco
    // (public.brizu_criar_override): ou tudo grava, ou nada.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: override, error } = await supabaseAdmin.rpc(
      "brizu_criar_override" as never,
      {
        _shop_id: data.shop_id,
        _new_plan: data.new_plan,
        _source: data.source,
        _action: data.action,
        _reason: data.reason ?? null,
        _amount_cents: data.amount_cents ?? 0,
        _expires_at: data.expires_at ?? null,
        _granted_by: context.userId,
      } as never,
    );
    if (error || !override) {
      logger.error("[billing-override] override não gravado", {
        shopId: data.shop_id,
        motivo: error?.message,
        codigo: error?.code,
      });
      throw new Error("billing_override_falhou");
    }
    // a própria transação devolve o override gravado (sem leitura pós-commit)
    return {
      override:
        override as unknown as Database["public"]["Tables"]["subscription_overrides"]["Row"],
    };
  });

export const revokeOverride = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string; reason?: string }) => d)
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { error } = await context.supabase
      .from("subscription_overrides")
      .update({ active: false, reason: data.reason ?? "Revogado pelo admin" })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const billingDashboard = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);

    const [shopsR, overridesR, subsR] = await Promise.all([
      context.supabase.from("shops").select("id,plan,plan_status"),
      context.supabase
        .from("subscription_overrides")
        .select("source,amount_cents,new_plan,action,expires_at,active")
        .eq("active", true),
      context.supabase
        .from("stripe_subscriptions")
        .select("status,price_id,environment")
        .in("status", ["active", "trialing"]),
    ]);

    if (shopsR.error) throw new Error(shopsR.error.message);
    if (overridesR.error) throw new Error(overridesR.error.message);

    const overrides = overridesR.data ?? [];
    const shops = shopsR.data ?? [];
    const subs = subsR.data ?? [];

    const activeOverrideShops = overrides.filter(
      (o) => o.action !== "cancel" && o.action !== "block",
    ).length;

    const trials = overrides.filter((o) => o.action === "trial").length;
    const pix = overrides.filter((o) => o.source === "pix").length;
    const stripeCount = subs.length;
    const totalActive = shops.filter(
      (s) => s.plan_status === "active" || s.plan_status === "trialing",
    ).length;

    const manualRevenueCents = overrides
      .filter((o) => o.source !== "stripe")
      .reduce((sum, o) => sum + (o.amount_cents || 0), 0);

    // Rough MRR from stripe subs: counted as active subs * fallback (since price not joined here)
    const stripeRevenueCents = 0; // hook into stripe prices if needed

    return {
      stats: {
        activeClients: totalActive,
        trials,
        pix,
        stripe: stripeCount,
        mrrCents: manualRevenueCents + stripeRevenueCents,
        manualRevenueCents,
        stripeRevenueCents,
        overrideShops: activeOverrideShops,
      },
    };
  });
