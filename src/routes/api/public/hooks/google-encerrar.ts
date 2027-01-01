/**
 * Limpeza da agenda do Google de quem saiu da equipe.
 *
 * POST /api/public/hooks/google-encerrar
 * Chamado pelo pg_cron a cada 10 min (migração 20261124003390, rotina brizu-encerrar-google) com Bearer CRON_SECRET.
 * Desligada em private.brizu_apagar_em_terceiros, não faz nada e responde 200 com ligada: false. Conexão que não sai
 * depois de cinco tentativas responde 503 (alerta no monitoramento). Falha fechada: sem segredo configurado, não roda.
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

export const Route = createFileRoute("/api/public/hooks/google-encerrar")({
  server: {
    handlers: {
      POST: vigiada("brizu-encerrar-google", async ({ request }) => {
        const segredo = conferirSegredoDoPedido(
          request,
          "authorization",
          lerAmbiente("CRON_SECRET"),
          { aparar: true },
        );
        if (segredo === "sem_segredo") {
          return new Response("Cron secret not configured", { status: 503 });
        }
        if (segredo !== "ok") {
          const negado = await checkRateLimit(
            `google-encerrar:unauth:${getClientIp(request)}`,
            10,
            60,
          );
          if (!negado.allowed) return tooManyRequests(negado.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }
        const rl = await checkRateLimit("google-encerrar:global", 12, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        try {
          const { encerrarConexoesDoGoogle } = await import("@/lib/google/google-encerrar.server");
          const r = await encerrarConexoesDoGoogle();
          logger.info("[google-encerrar] rodada concluída", r);
          return Response.json(
            { ok: r.presas === 0, ...r },
            { status: r.presas === 0 ? 200 : 503 },
          );
        } catch (erro) {
          logger.warn("[google-encerrar] falhou", {
            erro: erro instanceof Error ? erro.message : "desconhecido",
          });
          return Response.json({ ok: false }, { status: 503 });
        }
      }),
    },
  },
});
