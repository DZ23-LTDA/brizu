// Cron hook: gera ações Sofia pendentes para cada shop (executado diariamente).
// Chamado por pg_cron com header apikey=SUPABASE_PUBLISHABLE_KEY.
import { textoDoRamo } from "@/lib/loja/ramos";
import { EM_ABERTO } from "@/lib/estados-agendamento";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { hojeNaLoja, instanteNaLoja } from "@/lib/shop-clock";
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { lerTudoPorId } from "@/lib/comum/leitura-paginada";
import { logger } from "@/lib/infra/logger";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

const FAZ_UM_TEMPO = "Olá! Faz um tempo desde a sua última visita. Quer marcar o próximo horário?";

type Loja = {
  id: string;
  owner_id: string;
  name: string;
  timezone: string;
  ramos: string[] | null;
};

// ok: true não basta aqui: falha por dentro não conta como terminou bem
const ROTINA = {
  nome: "brizu-sofia-insights",
  falhou: (c: Record<string, unknown>) => Number(c.falhas) > 0 && !c.totalCreated,
  falhas: (c: Record<string, unknown>) => Number(c.falhas),
};

export const Route = createFileRoute("/api/public/hooks/sofia-auto-insights")({
  server: {
    handlers: {
      POST: vigiada(ROTINA, async ({ request }) => {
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

        // todas as páginas: uma leitura só parava nas primeiras 1.000 lojas
        const { data: shops, error: shopsErr } = await lerTudoPorId<Loja>(() =>
          supabaseAdmin.from("shops").select("id, owner_id, name, timezone, ramos"),
        );
        if (shops === null) {
          logger.error("[sofia-auto-insights] falha ao ler as lojas", shopsErr);
          return new Response(JSON.stringify({ error: "leitura dos estabelecimentos falhou" }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          });
        }

        let created = 0;
        let falhas = 0;
        const results: Array<{ shopId: string; created: number; skipped: string[] }> = [];

        for (const shop of shops) {
          const skipped: string[] = [];
          let shopCreated = 0;
          const doRamo = textoDoRamo(shop.ramos);

          // 1) Segmentos: contados no banco
          const contarSegmento = async (segmento: string) => {
            const { count, error } = await supabaseAdmin
              .from("client_intelligence")
              .select("client_id", { count: "exact", head: true })
              .eq("shop_id", shop.id)
              .eq("segment", segmento);
            if (error) logger.error("[sofia-auto-insights] falha ao contar segmento", error);
            if (error) falhas += 1;
            return error ? null : (count ?? 0);
          };
          const [dormentes, emRisco] = await Promise.all([
            contarSegmento("dormente"),
            contarSegmento("em_risco"),
          ]);

          // 2) Forecast próximos 30 dias
          const now = new Date();
          const next30 = new Date(now.getTime() + 30 * 86400000).toISOString();
          const { count: futuros, error: erroFuturos } = await supabaseAdmin
            .from("appointments")
            .select("id", { count: "exact", head: true })
            .eq("shop_id", shop.id)
            .gte("starts_at", now.toISOString())
            .lte("starts_at", next30)
            .in("status", [...EM_ABERTO]);
          const suggestions: Array<{
            kind: "campaign_dormant" | "campaign_at_risk" | "campaign_low_occupancy";
            title: string;
            message: string;
          }> = [];

          if (dormentes) {
            suggestions.push({
              kind: "campaign_dormant",
              title: doRamo`Reativar ${dormentes} clientes dormentes`,
              message: FAZ_UM_TEMPO,
            });
          }
          if (emRisco) {
            suggestions.push({
              kind: "campaign_at_risk",
              title: doRamo`${emRisco} clientes em risco`,
              message: FAZ_UM_TEMPO,
            });
          }
          if (erroFuturos) {
            falhas += 1;
            // leitura que falhou não é agenda vazia
            logger.error("[sofia-auto-insights] falha ao contar a agenda", erroFuturos);
          } else if (!futuros) {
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
          const { data: existing, error: existingErr } = await supabaseAdmin
            .from("sofia_actions")
            .select("kind, created_at")
            .eq("shop_id", shop.id)
            .in(
              "kind",
              suggestions.map((s) => s.kind),
            )
            .gte("created_at", inicioDoDia);
          if (existingErr) {
            falhas += 1;
            continue;
          }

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
            if (insErr) falhas += 1;
            else {
              shopCreated += 1;
              created += 1;
            }
          }

          results.push({ shopId: shop.id, created: shopCreated, skipped });
        }

        return new Response(JSON.stringify({ ok: true, totalCreated: created, falhas, results }), {
          headers: { "Content-Type": "application/json" },
        });
      }),
    },
  },
});
