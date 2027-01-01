/**
 * Renovação dos canais de aviso do Google Agenda.
 *
 * POST /api/public/hooks/google-agenda-renovar
 * Chamado pelo pg_cron (migração 20261124001330) com Bearer CRON_SECRET,
 * de hora em hora. Cada canal do Google vence em até 7 dias; esta rota
 * troca os que vencem nas próximas 48 h (src/lib/google/google-calendar.server.ts).
 * Falha fechada: sem segredo configurado, não roda.
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

/** Uma conexão que falha é rotina; todas falhando, sem nenhuma renovada nem relida, não é. */
const ROTINA = {
  nome: "brizu-renovar-canais-google",
  falhou: (c: Record<string, unknown>) => Number(c.falhas) > 0 && !c.renovados && !c.relidos,
  falhas: (c: Record<string, unknown>) => Number(c.falhas),
};

export const Route = createFileRoute("/api/public/hooks/google-agenda-renovar")({
  server: {
    handlers: {
      POST: vigiada(ROTINA, async ({ request }) => {
        // Só o esquema Bearer: o segredo puro (sem "Bearer ") ou outro esquema é recusado.
        const segredo = conferirSegredoDoPedido(
          request,
          "authorization",
          lerAmbiente("CRON_SECRET"),
          {
            aparar: true,
          },
        );
        if (segredo === "sem_segredo") {
          return new Response("Cron secret not configured", { status: 503 });
        }
        if (segredo !== "ok") {
          const negado = await checkRateLimit(
            `google-agenda-renovar:unauth:${getClientIp(request)}`,
            10,
            60,
          );
          if (!negado.allowed) return tooManyRequests(negado.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }
        const rl = await checkRateLimit("google-agenda-renovar:global", 6, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        try {
          const { renovarCanaisDoGoogle } = await import("@/lib/google/google-calendar.server");
          const r = await renovarCanaisDoGoogle();
          logger.info("[google-agenda-renovar] concluída", r);
          // Falha de uma conexão (ex.: acesso revogado) é rotina e já espera
          // 6 h na fila; 503 só quando nada pode funcionar (sem segredo).
          return Response.json({ ok: !r.semSegredo, ...r }, { status: r.semSegredo ? 503 : 200 });
        } catch (erro) {
          logger.warn("[google-agenda-renovar] falhou", {
            erro: erro instanceof Error ? erro.message : "desconhecido",
          });
          return Response.json({ ok: false }, { status: 503 });
        }
      }),
    },
  },
});
