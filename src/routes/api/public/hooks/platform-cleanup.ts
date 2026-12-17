/**
 * Quest §43 — Job de manutenção/cleanup da plataforma.
 *
 * POST /api/public/hooks/platform-cleanup
 * Chamado pela rotina brizu-limpeza-plataforma (pg_cron + pg_net, migração
 * 20261124002850) com o cabeçalho x-cron-secret = CRON_SECRET.
 * Retenção idempotente e tenant-safe (só dados de plataforma, nunca dados
 * de negócio do tenant):
 * - idempotency_keys processadas > 30 dias
 * - payment_provider_events processados/skipped > 90 dias
 * - whatsapp_audit_logs > 180 dias
 * Observável: retorna contagens por categoria; sem secrets em log (§47).
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86400000).toISOString();
}

export const Route = createFileRoute("/api/public/hooks/platform-cleanup")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // Fail-closed: sem secret configurado, nunca executa.
        const segredo = conferirSegredoDoPedido(
          request,
          "x-cron-secret",
          lerAmbiente("CRON_SECRET"),
          { aparar: true },
        );
        if (segredo === "sem_segredo") {
          return new Response("Cron secret not configured", { status: 503 });
        }
        if (segredo !== "ok") {
          const rejected = await checkRateLimit(
            `platform-cleanup:unauth:${getClientIp(request)}`,
            10,
            60,
          );
          if (!rejected.allowed) return tooManyRequests(rejected.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }

        const rl = await checkRateLimit("platform-cleanup:global", 10, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const now = new Date().toISOString();
        const cutoffIdem = daysAgo(30);
        const cutoffEvts = daysAgo(90);
        const cutoffWal = daysAgo(180);

        // 1) Idempotency keys antigas (replay window já expirou).
        const { count: idem, error: c1 } = await supabaseAdmin
          .from("idempotency_keys")
          .select("key", { count: "exact", head: true })
          .lt("created_at", cutoffIdem)
          .lt("expires_at", now)
          .not("response_status", "is", null);
        const { error: e1 } = await supabaseAdmin
          .from("idempotency_keys")
          .delete()
          .lt("created_at", cutoffIdem)
          .lt("expires_at", now)
          .not("response_status", "is", null);
        if (e1) logger.warn("[platform-cleanup] idempotency cleanup failed", { error: e1.message });

        // 2) Provider events já processados (raw auditado retido 90 dias).
        const { count: evts, error: c2 } = await supabaseAdmin
          .from("payment_provider_events")
          .select("id", { count: "exact", head: true })
          .in("processing_status", ["processed", "skipped"])
          .lt("received_at", cutoffEvts);
        const { error: e2 } = await supabaseAdmin
          .from("payment_provider_events")
          .delete()
          .in("processing_status", ["processed", "skipped"])
          .lt("received_at", cutoffEvts);
        if (e2)
          logger.warn("[platform-cleanup] provider events cleanup failed", { error: e2.message });

        // 3) Audit logs de WhatsApp antigos.
        const { count: wal, error: c3 } = await supabaseAdmin
          .from("whatsapp_audit_logs")
          .select("id", { count: "exact", head: true })
          .lt("created_at", cutoffWal);
        const { error: e3 } = await supabaseAdmin
          .from("whatsapp_audit_logs")
          .delete()
          .lt("created_at", cutoffWal);
        if (e3)
          logger.warn("[platform-cleanup] whatsapp audit cleanup failed", { error: e3.message });

        const result = {
          ok: !c1 && !c2 && !c3 && !e1 && !e2 && !e3,
          removed: {
            idempotencyKeys: idem ?? 0,
            providerEvents: evts ?? 0,
            whatsappAuditLogs: wal ?? 0,
          },
        };
        logger.info("[platform-cleanup] done", result);
        return Response.json(
          { ok: result.ok, data: result.removed },
          { status: result.ok ? 200 : 503 },
        );
      },
    },
  },
});
