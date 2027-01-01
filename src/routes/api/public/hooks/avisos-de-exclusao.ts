/**
 * Envia os e-mails de exclusão de conta que estão na fila.
 *
 * POST /api/public/hooks/avisos-de-exclusao, chamado pelo pg_cron a cada 5 min (migração 20261124003522, rotina
 * brizu-avisos-de-exclusao) com o CRON_SECRET no cabeçalho x-cron-secret. Falha fechada: sem segredo, não roda.
 */
import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { somaDeFalhas, vigiada } from "@/lib/infra/rotina-vigiada.server";

/** A rota responde 200 mesmo com envio perdido (a fila tenta de novo): se nada saiu, não é terminar bem. */
const ROTINA = {
  nome: "brizu-avisos-de-exclusao",
  falhou: (c: Record<string, unknown>) => !(c.falhou === 0 && c.sem_envio === 0) && !c.enviado,
  falhas: (c: Record<string, unknown>) => somaDeFalhas(c.falhou, c.sem_envio, c.recusado),
};

export const Route = createFileRoute("/api/public/hooks/avisos-de-exclusao")({
  server: {
    handlers: {
      POST: vigiada(ROTINA, async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          const negado = await checkRateLimit(
            `avisos-de-exclusao:unauth:${getClientIp(request)}`,
            10,
            60,
          );
          if (!negado.allowed) return tooManyRequests(negado.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }
        // 12 rodadas por hora; a folga cobre a repetição manual
        const rl = await checkRateLimit("avisos-de-exclusao:global", 30, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        try {
          const { enviarAvisosDeExclusao } =
            await import("@/lib/plataforma/avisos-de-exclusao.server");
          const r = await enviarAvisosDeExclusao();
          return Response.json({ ok: true, ...r });
        } catch (erro) {
          logger.warn("[avisos-de-exclusao] falhou", {
            erro: erro instanceof Error ? erro.name : "desconhecido",
          });
          return Response.json({ ok: false }, { status: 503 });
        }
      }),
    },
  },
});
