import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logPlatformAudit } from "@/lib/plataforma/platform-audit.server";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { TIERS } from "@/lib/financeiro/billing/catalog";
import { conceder } from "@/lib/plataforma/concessao.server";
import { devolverAoAr, tirarDoAr } from "@/lib/plataforma/fora-do-ar.server";

const comMotivo = z.object({
  shop_id: z.string().uuid(),
  reason: z.string().trim().min(3).max(500),
});
const soALoja = z.object({ shop_id: z.string().uuid() });

/** Suspende: acesso restrito e fora da vitrine, sem tocar no plano nem na cobrança. */
export const platformSuspendShop = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => comMotivo.parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    await tirarDoAr(data.shop_id, "suspensao", data.reason);
    await logPlatformAudit({
      action: "shop.suspend",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
      reason: data.reason,
    });
    return { ok: true };
  });

/** Desfaz só a suspensão: quem não paga volta sem plano. */
export const platformReactivateShop = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => soALoja.parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    await devolverAoAr(data.shop_id, "suspensao");
    await logPlatformAudit({
      action: "shop.reactivate",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
    });
    return { ok: true };
  });

/** Troca o plano por uma concessão manual, que fica registrada e pode ser revogada. */
export const platformChangeShopPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => comMotivo.extend({ new_plan: z.enum(TIERS) }).parse(d))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context);
    const concessao = await conceder({
      shop_id: data.shop_id,
      new_plan: data.new_plan,
      source: "manual",
      action: "change_plan",
      reason: data.reason,
      granted_by: context.userId,
    });
    await logPlatformAudit({
      action: "shop.change_plan",
      actor_id: context.userId,
      target_shop_id: data.shop_id,
      reason: data.reason,
      metadata: { from: concessao.old_plan, to: data.new_plan, override_id: concessao.id },
    });
    return { ok: true };
  });
