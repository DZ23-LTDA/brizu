/**
 * POST /api/public/hooks/whatsapp-media-retention
 *
 * Deliberately not scheduled by the application. An operator must configure a
 * separate secret and a controlled scheduler after reviewing the bucket's
 * retention policy. The job itself is conservative: legacy/unmarked objects
 * are never removed.
 */
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";
import { timingSafeEqualStr } from "@/lib/quest/secrets.server";

export const Route = createFileRoute("/api/public/hooks/whatsapp-media-retention")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const expected = process.env.WHATSAPP_MEDIA_RETENTION_SECRET?.trim();
        if (!expected) return new Response("Cron secret not configured", { status: 503 });

        const auth = request.headers.get("authorization") ?? "";
        const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : auth.trim();
        if (!bearer || !timingSafeEqualStr(bearer, expected)) {
          const rejected = await checkRateLimit(
            `whatsapp-media-retention:unauth:${getClientIp(request)}`,
            6,
            60,
          );
          if (!rejected.allowed) return tooManyRequests(rejected.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }

        const rate = await checkRateLimit("whatsapp-media-retention:global", 2, 60);
        if (!rate.allowed) return tooManyRequests(rate.retryAfter);

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { purgeExpiredWhatsAppMedia } = await import("@/lib/whatsapp-media-retention.server");
        try {
          const result = await purgeExpiredWhatsAppMedia({ storage: supabaseAdmin.storage });
          logger.info("[whatsapp-media-retention] done", result);
          return Response.json({ ok: true, data: result });
        } catch (error) {
          logger.error("[whatsapp-media-retention] failed", error);
          return Response.json({ ok: false, error: "retention_cleanup_failed" }, { status: 503 });
        }
      },
    },
  },
});
