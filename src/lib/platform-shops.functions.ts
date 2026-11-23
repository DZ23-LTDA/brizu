import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logPlatformAudit } from "@/lib/platform-audit.server";
import { assertSuperAdmin } from "@/lib/platform-auth.server";

const idSchema = z.object({ shop_id: z.string().uuid(), reason: z.string().optional() });

/** Suspende a barbearia (plan_status='canceled') */
export const platformSuspendShop = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => idSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { error } = await context.supabase
      .from("shops")
      .update({ plan_status: "canceled" })
      .eq("id", data.shop_id);
    if (error) throw new Error(error.message);
    await logPlatformAudit({
      action: "shop.suspend",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
      reason: data.reason ?? null,
    });
    return { ok: true };
  });

/** Reativa a barbearia */
export const platformReactivateShop = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => idSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { error } = await context.supabase
      .from("shops")
      .update({ plan_status: "active" })
      .eq("id", data.shop_id);
    if (error) throw new Error(error.message);
    await logPlatformAudit({
      action: "shop.reactivate",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
      reason: data.reason ?? null,
    });
    return { ok: true };
  });

/** Troca o plano da barbearia */
export const platformChangeShopPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        shop_id: z.string().uuid(),
        new_plan: z.string().min(1),
        reason: z.string().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { data: prev } = await context.supabase
      .from("shops")
      .select("plan")
      .eq("id", data.shop_id)
      .maybeSingle();
    const { error } = await context.supabase
      .from("shops")
      .update({ plan: data.new_plan, plan_status: "active" })
      .eq("id", data.shop_id);
    if (error) throw new Error(error.message);
    await logPlatformAudit({
      action: "shop.change_plan",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
      reason: data.reason ?? null,
      metadata: { from: prev?.plan ?? null, to: data.new_plan },
    });
    return { ok: true };
  });

/** Gera magic link para entrar como o owner da loja (impersonação auditada) */
export const platformImpersonateShopOwner = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ shop_id: z.string().uuid(), reason: z.string().min(3) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);

    const { data: shop, error: shopErr } = await context.supabase
      .from("shops")
      .select("id,name,owner_id")
      .eq("id", data.shop_id)
      .maybeSingle();
    if (shopErr) throw new Error(shopErr.message);
    if (!shop?.owner_id) throw new Error("Shop sem owner");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: u, error: uErr } = await supabaseAdmin.auth.admin.getUserById(shop.owner_id);
    if (uErr || !u.user?.email) throw new Error(uErr?.message ?? "Owner sem email");

    const { data: link, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
      type: "magiclink",
      email: u.user.email,
    });
    if (linkErr) throw new Error(linkErr.message);

    await logPlatformAudit({
      action: "shop.impersonate_owner",
      actor_id: context.userId,
      target_user_id: shop.owner_id,
      target_shop_id: shop.id,
      reason: data.reason,
      metadata: { owner_email: u.user.email, shop_name: shop.name },
    });

    return { action_link: link.properties?.action_link ?? null, email: u.user.email };
  });
