// Cron hook: evaluates Sofia return-drift degradation alerts (PR-036).
// Aggregates only — no PII, no messages, no campaigns.
// Triggered by pg_cron with header x-cron-secret=CRON_SECRET.
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";

export const Route = createFileRoute("/api/public/hooks/sofia-return-drift-alerts")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`sofia-return-drift-alerts:${ip}`, 6, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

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

        const { evaluateReturnDriftAlerts } =
          await import("@/lib/sofia-return-drift-alerts.server");
        const result = await evaluateReturnDriftAlerts();

        // Strip raw alerts from HTTP body — only aggregates leave the worker.
        const { alerts: _alerts, ...summary } = result;
        void _alerts;

        return new Response(JSON.stringify({ ok: true, ...summary }), {
          headers: { "Content-Type": "application/json" },
          status: result.status === "failed" ? 500 : 200,
        });
      },
    },
  },
});
