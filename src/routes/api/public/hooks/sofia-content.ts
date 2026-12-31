import { logger } from "@/lib/infra/logger";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

export const Route = createFileRoute("/api/public/hooks/sofia-content")({
  server: {
    handlers: {
      POST: vigiada("brizu-sofia-conteudo", async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        const ip = getClientIp(request);
        const rl = await checkRateLimit(`sofia-content:${ip}`, 6, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        try {
          const { runSofiaContentEngine } = await import("@/lib/sofia/sofia-content.server");
          const result = await runSofiaContentEngine();
          return new Response(JSON.stringify(result), {
            status: result.ok ? 200 : 500,
            headers: { "Content-Type": "application/json" },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          logger.error("[sofia-content route] crash", msg);
          return new Response(JSON.stringify({ ok: false, error: msg }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          });
        }
      }),
    },
  },
});
