// Cron hook: weekly backtest of Sofia return-prediction drift per shop.
// Persists aggregated snapshots in public.sofia_return_drift_snapshots.
// Triggered by pg_cron Sundays 04:45 UTC with header x-cron-secret=CRON_SECRET.
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";

export const Route = createFileRoute("/api/public/hooks/sofia-return-drift-backtest")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`sofia-return-drift-backtest:${ip}`, 4, 60);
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

        let windowDays = 90;
        try {
          const body = (await request.json()) as { window_days?: number } | null;
          if (body && typeof body.window_days === "number") {
            windowDays = Math.min(365, Math.max(7, Math.round(body.window_days)));
          }
        } catch {
          // ignore — default window
        }

        const { runReturnDriftBacktest } = await import("@/lib/sofia-return-drift-backtest.server");
        const result = await runReturnDriftBacktest(windowDays);

        return new Response(JSON.stringify({ ok: true, ...result }), {
          headers: { "Content-Type": "application/json" },
          status: result.status === "failed" ? 500 : 200,
        });
      },
    },
  },
});
