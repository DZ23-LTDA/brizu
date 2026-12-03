/**
 * Outbox Consumer Cron — processes pending outbox events.
 *
 * Called on a schedule (e.g., every 5 seconds via Nitro server plugin,
 * or by an external cron hitting this endpoint).
 *
 * Security: protected by CRON_SECRET header.
 */

import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/logger";

export const Route = createFileRoute("/api/cron/outbox-process")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const json = () => ({ "Content-Type": "application/json" });

        // Verify cron secret. Fails CLOSED: a missing or blank CRON_SECRET must
        // reject, never wave the request through. Compared in constant time so
        // the secret cannot be recovered byte-by-byte from response timing.
        const authHeader = request.headers.get("authorization") ?? "";
        const expected = process.env.CRON_SECRET ?? "";
        const { timingSafeEqual } = await import("crypto");
        const presented = Buffer.from(authHeader);
        const wanted = Buffer.from(expected ? `Bearer ${expected}` : "");
        if (
          !expected ||
          presented.length !== wanted.length ||
          !timingSafeEqual(presented, wanted)
        ) {
          return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
            status: 401,
            headers: json(),
          });
        }

        try {
          const { processOutboxBatch, getOutboxStats } =
            await import("@/lib/realtime/outbox-consumer.server");
          await import("@/lib/realtime/channel-handlers.server"); // Register all channel handlers
          const batchSize = 10;
          const processed = await processOutboxBatch(batchSize);
          const stats = await getOutboxStats();

          logger.info("outbox_cron_processed", { processed, stats });

          return new Response(
            JSON.stringify({
              ok: true,
              processed,
              stats: {
                pending: stats.pending,
                processing: stats.processing,
                failed: stats.failed,
                dead_letter: stats.dead_letter,
              },
            }),
            { status: 200, headers: json() },
          );
        } catch (err) {
          logger.error("outbox_cron_error", err);
          return new Response(JSON.stringify({ ok: false, error: "internal_error" }), {
            status: 500,
            headers: json(),
          });
        }
      },
    },
  },
});
