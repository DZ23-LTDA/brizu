// Cron hook: evaluates Sofia return-drift degradation alerts (PR-036).
// Aggregates only — no PII, no messages, no campaigns.
// Triggered by pg_cron with header x-cron-secret=CRON_SECRET.
import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

const ROTINA = {
  nome: "brizu-sofia-alertas-retorno",
  falhou: (c: Record<string, unknown>) => c.status === "partial",
};

export const Route = createFileRoute("/api/public/hooks/sofia-return-drift-alerts")({
  server: {
    handlers: {
      POST: vigiada(ROTINA, async ({ request }) => {
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`sofia-return-drift-alerts:${ip}`, 6, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        const { evaluateReturnDriftAlerts } =
          await import("@/lib/sofia/sofia-return-drift-alerts.server");
        const result = await evaluateReturnDriftAlerts();

        // Strip raw alerts from HTTP body — only aggregates leave the worker.
        const { alerts: _alerts, ...summary } = result;
        void _alerts;

        return new Response(JSON.stringify({ ok: true, ...summary }), {
          headers: { "Content-Type": "application/json" },
          status: result.status === "failed" ? 500 : 200,
        });
      }),
    },
  },
});
