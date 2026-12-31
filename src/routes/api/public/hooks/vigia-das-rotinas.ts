/**
 * E-mail de rotina automática atrasada.
 *
 * POST /api/public/hooks/vigia-das-rotinas, chamado pelo pg_cron a cada 10 min (migração 20261124003660, rotina
 * brizu-vigia-aviso) com o CRON_SECRET no cabeçalho x-cron-secret. Falha fechada: sem segredo, não roda.
 */
import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";

export const Route = createFileRoute("/api/public/hooks/vigia-das-rotinas")({
  server: {
    handlers: {
      POST: vigiada("brizu-vigia-aviso", async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          const negado = await checkRateLimit(
            `vigia-das-rotinas:unauth:${getClientIp(request)}`,
            10,
            60,
          );
          if (!negado.allowed) return tooManyRequests(negado.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }
        // 6 rodadas por hora; a folga cobre a repetição manual
        const rl = await checkRateLimit("vigia-das-rotinas:global", 30, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        try {
          const { enviarAvisosDaVigia } = await import("@/lib/plataforma/vigia-das-rotinas.server");
          return Response.json({ ok: true, ...(await enviarAvisosDaVigia()) });
        } catch (erro) {
          logger.warn("[vigia] e-mail não saiu", { erro: resumoDoErro(erro) });
          return Response.json({ ok: false }, { status: 503 });
        }
      }),
    },
  },
});
