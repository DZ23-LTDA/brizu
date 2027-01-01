/**
 * Limpeza das fotos de perfil de contas já excluídas (LGPD).
 *
 * POST /api/public/hooks/limpeza-fotos-perfil
 * Chamado pelo pg_cron a cada 10 min (migração 20261124002010, item 11) com
 * Bearer CRON_SECRET.
 *
 * A exclusão de conta registra a limpeza das fotos ANTES de apagar a conta e
 * apaga as fotos logo DEPOIS. Se o Storage falhar nessa hora, o registro fica
 * (private.limpeza_de_fotos_pendente) e esta rotina refaz até dar certo:
 * nenhuma foto pública de conta excluída depende de alguém abrir uma tela.
 * Pendência com mais de 1 h vira alerta no log (erro). Falha fechada: sem
 * segredo configurado, não roda.
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

export const Route = createFileRoute("/api/public/hooks/limpeza-fotos-perfil")({
  server: {
    handlers: {
      POST: vigiada("brizu-limpeza-fotos-perfil", async ({ request }) => {
        const segredo = conferirSegredoDoPedido(
          request,
          "authorization",
          lerAmbiente("CRON_SECRET"),
          {
            aceitaSemBearer: true,
            aparar: true,
          },
        );
        if (segredo === "sem_segredo") {
          return new Response("Cron secret not configured", { status: 503 });
        }
        if (segredo !== "ok") {
          const negado = await checkRateLimit(
            `limpeza-fotos-perfil:unauth:${getClientIp(request)}`,
            10,
            60,
          );
          if (!negado.allowed) return tooManyRequests(negado.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }
        const rl = await checkRateLimit("limpeza-fotos-perfil:global", 12, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const { limparFotosPendentes } = await import("@/lib/conta/foto-de-perfil.server");
        const r = await limparFotosPendentes();
        if (r.falhou) return Response.json({ ok: false }, { status: 503 });
        logger.info("[limpeza-fotos-perfil] concluída", r);
        return Response.json({ ok: r.ficaram === 0, ...r }, { status: r.ficaram ? 503 : 200 });
      }),
    },
  },
});
