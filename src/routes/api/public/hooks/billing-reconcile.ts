import { logger } from "@/lib/logger";
import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { updateSubscriptionState, toBillingCycle } from "@/lib/billing/subscription-state.server";

export const Route = createFileRoute("/api/public/hooks/billing-reconcile")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // 1. Auth check
        const secret = request.headers.get("x-cron-secret") || "";
        const expected = process.env.CRON_SECRET || "";
        const { timingSafeEqual } = await import("crypto");
        const a = Buffer.from(secret);
        const b = Buffer.from(expected);

        if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
          return new Response("Unauthorized", { status: 401 });
        }

        // 2. Reconciliacao Pix/Woovi (pendentes das ultimas 72h).
        // Substitui a varredura MisticPay. Pergunta a Woovi o estado real e
        // aplica a mesma transicao do webhook -- inclusive a ativacao do plano.
        let pix = { checked: 0, updated: 0, failed: 0 };
        let pixUnavailable = false;
        try {
          const billing = await import("@/lib/quest/billing.server");
          pix = await billing.reconcilePendingPixCharges(72);
        } catch {
          // Dunning permanece independente, mas reconciliação incompleta não é sucesso.
          pixUnavailable = true;
          logger.error("[billing-reconcile] reconciliacao Pix indisponivel");
        }

        // 3. Expiration Logic (Dunning)
        const now = new Date().toISOString();
        const { data: expiredShops, error: shopsError } = await supabaseAdmin
          .from("shops")
          .select("id, plan, plan_cycle, plan_expires_at")
          .eq("plan_status", "active")
          .lt("plan_expires_at", now);

        const dunning = { updated: 0, failed: 0 };
        for (const shop of shopsError ? [] : (expiredShops ?? [])) {
          const graceLimit = new Date(
            new Date(shop.plan_expires_at!).getTime() + 3 * 24 * 3600 * 1000,
          );

          if (new Date() > graceLimit) {
            try {
              await updateSubscriptionState({
                shopId: shop.id,
                status: "past_due",
                plan: shop.plan || "starter",
                cycle: toBillingCycle(shop.plan_cycle),
                gateway: "manual",
                expiresAt: shop.plan_expires_at,
                metadata: { dunning: "expired_grace_period" },
              });
              dunning.updated++;
            } catch {
              dunning.failed++;
              logger.error("[billing-reconcile] persistencia do dunning incompleta");
            }
          }
        }

        const success = !pixUnavailable && pix.failed === 0 && !shopsError && dunning.failed === 0;
        return Response.json(
          { success, pix, dunning, pixUnavailable, dunningUnavailable: Boolean(shopsError) },
          { status: success ? 200 : 503 },
        );
      },
    },
  },
});
