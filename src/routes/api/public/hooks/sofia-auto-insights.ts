// Cron hook: gera ações Sofia pendentes para cada shop (executado diariamente).
// Chamado por pg_cron com header apikey=SUPABASE_PUBLISHABLE_KEY.
import { textoDoRamo } from "@/lib/loja/ramos";
import { EM_ABERTO } from "@/lib/estados-agendamento";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { hojeNaLoja, instanteNaLoja } from "@/lib/shop-clock";
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";

const FAZ_UM_TEMPO = "Olá! Faz um tempo desde a sua última visita. Quer marcar o próximo horário?";

export const Route = createFileRoute("/api/public/hooks/sofia-auto-insights")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`sofia-auto-insights:${ip}`, 6, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        const { data: shops, error: shopsErr } = await supabaseAdmin
          .from("shops")
          .select("id, owner_id, name, timezone, ramos");
        if (shopsErr) {
          return new Response(JSON.stringify({ error: shopsErr.message }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          });
        }

        let created = 0;
        const results: Array<{ shopId: string; created: number; skipped: string[] }> = [];

        for (const shop of shops ?? []) {
          const skipped: string[] = [];
          let shopCreated = 0;
          const doRamo = textoDoRamo(shop.ramos);

          // 1) Segmentos
          const { data: intel } = await supabaseAdmin
            .from("client_intelligence")
            .select("segment")
            .eq("shop_id", shop.id);

          const seg: Record<string, number> = {};
          for (const r of intel ?? []) {
            const s = (r as { segment: string }).segment;
            seg[s] = (seg[s] ?? 0) + 1;
          }

          // 2) Forecast próximos 30 dias
          const now = new Date();
          const next30 = new Date(now.getTime() + 30 * 86400000).toISOString();
          const { data: future } = await supabaseAdmin
            .from("appointments")
            .select("id")
            .eq("shop_id", shop.id)
            .gte("starts_at", now.toISOString())
            .lte("starts_at", next30)
            .in("status", [...EM_ABERTO]);

          const suggestions: Array<{
            kind: "campaign_dormant" | "campaign_at_risk" | "campaign_low_occupancy";
            title: string;
            message: string;
          }> = [];

          if ((seg["dormente"] ?? 0) > 0) {
            suggestions.push({
              kind: "campaign_dormant",
              title: doRamo`Reativar ${seg["dormente"]} clientes dormentes`,
              message: FAZ_UM_TEMPO,
            });
          }
          if ((seg["em_risco"] ?? 0) > 0) {
            suggestions.push({
              kind: "campaign_at_risk",
              title: doRamo`${seg["em_risco"]} clientes em risco`,
              message: FAZ_UM_TEMPO,
            });
          }
          if ((future?.length ?? 0) === 0) {
            suggestions.push({
              kind: "campaign_low_occupancy",
              title: "Agenda vazia próximos 30 dias",
              message: "Estamos com horários abertos. Quer marcar o seu?",
            });
          }

          // 3) Dedup: evita criar mesma ação no mesmo dia (o dia do relógio da loja)
          const inicioDoDia = instanteNaLoja(
            hojeNaLoja(now, shop.timezone),
            "00:00",
            shop.timezone,
          ).toISOString();
          const { data: existing } = await supabaseAdmin
            .from("sofia_actions")
            .select("kind, created_at")
            .eq("shop_id", shop.id)
            .gte("created_at", inicioDoDia);

          const existingKinds = new Set((existing ?? []).map((r) => (r as { kind: string }).kind));

          for (const s of suggestions) {
            if (existingKinds.has(s.kind)) {
              skipped.push(s.kind);
              continue;
            }
            const { error: insErr } = await supabaseAdmin.from("sofia_actions").insert({
              shop_id: shop.id,
              kind: s.kind,
              title: s.title,
              payload: { message: s.message, auto: true },
              created_by: shop.owner_id,
            });
            if (!insErr) {
              shopCreated += 1;
              created += 1;
            }
          }

          results.push({ shopId: shop.id, created: shopCreated, skipped });
        }

        return new Response(JSON.stringify({ ok: true, totalCreated: created, results }), {
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  },
});
