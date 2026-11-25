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

    const { data: shop, error: shopErr } = await context.supabase
      .from("shops")
      .select("plan, plan_cycle")
      .eq("id", data.shop_id)
      .maybeSingle();
    if (shopErr) throw new Error(shopErr.message);

    const { data: inserted, error } = await context.supabase
      .from("subscription_overrides")
      .insert({
        shop_id: data.shop_id,
        old_plan: shop?.plan ?? null,
        new_plan: data.new_plan,
        source: data.source,
        action: data.action,
        reason: data.reason ?? null,
        amount_cents: data.amount_cents ?? 0,
        expires_at: data.expires_at ?? null,
        granted_by: context.userId,
        active: true,
      })
      .select()
      .single();
    if (error) throw new Error(error.message);

    // Sync shops.plan / plan_status when applicable
    const newStatus =
      data.action === "block" || data.action === "cancel"
        ? "canceled"
        : data.action === "trial"
          ? "trialing"
          : "active";
    // mesma gravação atômica e versionada de todos os caminhos de plano
    // (public.brizu_gravar_estado_assinatura): sem vencimento novo, mantém o atual
    const { updateSubscriptionState, toBillingCycle } =
      await import("@/lib/billing/subscription-state.server");
    await updateSubscriptionState({
      shopId: data.shop_id,
      status: newStatus,
      plan: data.new_plan,
      cycle: toBillingCycle((shop as { plan_cycle?: string | null } | null)?.plan_cycle),
      gateway: "manual",
      expiresAt: data.expires_at ?? null,
      metadata: { source: "override", overrideId: (inserted as { id?: string }).id },
    });

    return { override: inserted };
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
