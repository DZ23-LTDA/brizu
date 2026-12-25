import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { TIERS } from "@/lib/financeiro/billing/catalog";
import { conceder, revogar } from "@/lib/plataforma/concessao.server";
import { logPlatformAudit } from "@/lib/plataforma/platform-audit.server";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

const ORIGENS = ["stripe", "pix", "cash", "manual", "partner", "lifetime", "trial"] as const;
const ACOES = [
  "grant",
  "block",
  "change_plan",
  "trial",
  "courtesy",
  "lifetime",
  "renew",
  "cancel",
] as const;
export type Source = (typeof ORIGENS)[number];
export type Action = (typeof ACOES)[number];

export const listOverrides = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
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
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("shops")
      .select("id,name,slug,plan,plan_status,created_at")
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message);
    return { items: data ?? [] };
  });

/** Testes grátis negados, encurtados ou com telefone repetido, para a plataforma conferir e conceder se for o caso. */
export const listCasosDoTesteGratis = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("brizu_casos_do_teste_gratis");
    if (error) throw new Error(error.message);
    return { items: data };
  });

/** Cobranças de quem deixou de ser a dona que a rotina ainda não conseguiu encerrar na Stripe. */
export const cobrancasDeQuemSaiu = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("brizu_cobrancas_a_encerrar_presas");
    if (error) throw new Error(error.message);
    return { items: data ?? [] };
  });

export const createOverride = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        shop_id: z.string().uuid(),
        new_plan: z.enum(TIERS),
        source: z.enum(ORIGENS),
        action: z.enum(ACOES),
        reason: z.string().max(500).optional(),
        amount_cents: z.number().int().min(0).optional(),
        expires_at: z.string().nullish(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    return { override: await conceder({ ...data, granted_by: context.userId }) };
  });

export const revokeOverride = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ id: z.string().uuid(), reason: z.string().trim().min(3).max(500) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const { shopId } = await revogar(data.id, data.reason, context.userId);
    await logPlatformAudit({
      action: "shop.revoke_override",
      actor_id: context.userId,
      target_shop_id: shopId,
      reason: data.reason,
      metadata: { override_id: data.id },
    });
    return { ok: true };
  });

export const billingDashboard = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [shopsR, overridesR, subsR] = await Promise.all([
      supabaseAdmin.from("shops").select("id,plan,plan_status"),
      supabaseAdmin
        .from("subscription_overrides")
        .select("source,amount_cents,new_plan,action,expires_at,active")
        .eq("active", true),
      supabaseAdmin
        .from("stripe_subscriptions")
        .select("status,price_id,environment")
        .in("status", ["active", "trialing"]),
    ]);

    if (shopsR.error) throw new Error(shopsR.error.message);
    if (overridesR.error) throw new Error(overridesR.error.message);
    if (subsR.error) throw new Error(subsR.error.message);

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
