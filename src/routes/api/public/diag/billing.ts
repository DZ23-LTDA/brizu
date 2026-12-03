import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { PLAN_TIERS } from "@/lib/billing/catalog";

export const Route = createFileRoute("/api/public/diag/billing")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const secret = request.headers.get("x-diag-key") || "";
        const expected = process.env.CRON_SECRET || "";
        const { timingSafeEqual } = await import("crypto");
        const a = Buffer.from(secret);
        const b = Buffer.from(expected);

        if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
          return new Response("Unauthorized", { status: 401 });
        }

        const url = new URL(request.url);
        const shopId = url.searchParams.get("shopId");

        if (!shopId) {
          // Geral
          const { count: activeShops } = await supabaseAdmin
            .from("shops")
            .select("*", { count: "exact", head: true })
            .eq("plan_status", "active");

          const { data: recentTx } = await supabaseAdmin
            .from("pix_charges")
            .select("id, shop_id, plan_code, amount_cents, status, created_at, paid_at")
            .order("created_at", { ascending: false })
            .limit(10);

          return Response.json({
            status: "ok",
            active_subscriptions: activeShops,
            plans_configured: [...PLAN_TIERS],
            recent_transactions: recentTx,
          });
        }

        // Específico por loja
        const { data: shop } = await supabaseAdmin
          .from("shops")
          .select("id, name, plan, plan_status, plan_expires_at, whatsapp_status")
          .eq("id", shopId)
          .single();

        const { data: txs } = await supabaseAdmin
          .from("pix_charges")
          .select("id, plan_code, amount_cents, status, created_at, paid_at")
          .eq("shop_id", shopId)
          .order("created_at", { ascending: false });

        return Response.json({
          shop,
          transactions: txs,
        });
      },
    },
  },
});
