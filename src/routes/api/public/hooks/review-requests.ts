import { logger } from "@/lib/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { deliverAppointmentMessage } from "@/lib/appointment-delivery.server";
// Cron: pede avaliação 2h após appointment.status='completed'. Claim persistido por atendimento.
// pg_cron deve chamar este endpoint a cada 15 minutos.
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";
import { origemDoSite } from "@/lib/origem-do-site";
import { telefoneEnvioBR } from "@/lib/phone";

export const Route = createFileRoute("/api/public/hooks/review-requests")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const provided = request.headers.get("x-cron-secret");
        const expected = process.env.CRON_SECRET;

        if (!expected || !provided) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        const { timingSafeEqual } = await import("crypto");
        const a = Buffer.from(provided);
        const b = Buffer.from(expected);

        if (a.length !== b.length || !timingSafeEqual(a, b)) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        const ip = getClientIp(request);
        const rl = await checkRateLimit(`review-requests:${ip}`, 10, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

        // Só atendimento com cliente que TEM telefone (nem nulo nem vazio: o
        // `neq` do PostgREST também descarta o nulo), do mais antigo ao mais
        // novo na janela: quem está sem telefone não ocupa o lote e continua
        // elegível se ganhar telefone dentro dos 14 dias (decisão do
        // orquestrador, 2026-12-02)
        const { data: appts, error } = await supabaseAdmin
          .from("appointments")
          .select(
            "id, shop_id, client_id, starts_at, shops(name, slug), clients!inner(name, phone)",
          )
          .eq("status", "completed")
          .is("review_request_sent_at", null)
          .neq("clients.phone", "")
          .lte("starts_at", cutoff)
          .gte("starts_at", new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString())
          .order("starts_at", { ascending: true })
          .limit(50);

        if (error) {
          logger.error("[review-requests] appointment query failed");
          return new Response(JSON.stringify({ ok: false, error: "appointment_query_failed" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          });
        }

        const rows = (appts ?? []) as Array<{
          id: string;
          shop_id: string;
          client_id: string | null;
          starts_at: string;
          shops: { name: string; slug: string } | null;
          clients: { name: string | null; phone: string | null } | null;
        }>;

        let sent = 0;
        let skipped = 0;
        let recoveryRequired = 0;
        let replayed = 0;

        for (const a of rows) {
          // só número brasileiro válido, com o 55 (a Evolution recebe o número
          // como vem); estrangeiro ou malformado é pulado e registrado sem o
          // número (decisão do orquestrador, 2026-12-02)
          const bruto = a.clients?.phone ?? "";
          const phone = telefoneEnvioBR(bruto);
          const shopName = a.shops?.name ?? "a empresa";
          if (!phone) {
            // telefone presente e fora do padrão nunca vai dar certo: o pedido
            // fica TRATADO (review_request_sent_at), para não voltar em todo
            // lote; sem telefone (a consulta já tira) segue elegível
            const invalido = bruto !== "";
            logger.info("[review-requests] envio pulado", {
              appointmentId: a.id,
              motivo: invalido ? "invalid_phone" : "no_phone",
            });
            // pulado conta sempre; falha ao marcar conta à parte (recoveryRequired)
            skipped++;
            if (invalido) {
              const tratado = await supabaseAdmin
                .from("appointments")
                .update({ review_request_sent_at: new Date().toISOString() })
                .eq("id", a.id)
                .eq("shop_id", a.shop_id)
                .is("review_request_sent_at", null)
                .select("id")
                .maybeSingle();
              if (tratado.error) {
                logger.error("[review-requests] falha ao marcar pedido tratado", {
                  appointmentId: a.id,
                });
                recoveryRequired++;
              }
            }
            continue;
          }
          const greet = a.clients?.name ? a.clients.name.split(" ")[0] : "tudo bem";
          const reviewUrl = a.shops?.slug ? `${origemDoSite()}/${a.shops.slug}#avaliar` : "";
          const text = `Oi ${greet}! 👋 Aqui é a Sofia da ${shopName}. Como foi seu atendimento? Sua opinião nos ajuda muito 💛${reviewUrl ? `\n\nDeixe sua avaliação: ${reviewUrl}` : ""}`;
          try {
            const result = await deliverAppointmentMessage({
              appointmentId: a.id,
              shopId: a.shop_id,
              kind: "review",
              phone,
              text,
            });
            if (result === "sent") sent++;
            else if (result === "skipped") skipped++;
            else if (result === "replayed") replayed++;
            else recoveryRequired++;
          } catch {
            logger.error("[review-requests] delivery persistence failed");
            recoveryRequired++;
          }
        }

        return new Response(
          JSON.stringify({
            ok: recoveryRequired === 0,
            considered: rows.length,
            sent,
            skipped,
            replayed,
            recoveryRequired,
          }),
          {
            status: recoveryRequired ? 503 : 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      },
      GET: async () => new Response("method not allowed", { status: 405 }),
    },
  },
});
