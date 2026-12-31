/**
 * Reconciliação das compensações pendentes da Evolution.
 *
 * POST /api/public/hooks/evolution-compensacoes
 * Chamado pelo pg_cron a cada 5 min (migração 20261124002090) com
 * `Authorization: Bearer <CRON_SECRET>`.
 *
 * Quando a instância de uma tentativa que falhou é apagada sem resposta
 * conclusiva do provedor, a loja fica com uma compensação pendente e não aceita
 * conexão nova até a ausência ser confirmada. Esta rotina confirma (ou apaga de
 * novo) sem depender de o dono abrir a tela. Pendência com mais de 1 h vira
 * alerta no log (erro). Falha fechada: sem segredo configurado, não roda.
 */
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

export const Route = createFileRoute("/api/public/hooks/evolution-compensacoes")({
  server: {
    handlers: {
      POST: vigiada("brizu-evolution-compensacoes", async ({ request }) => {
        // só o esquema Bearer: o segredo puro não vale
        const conferido = conferirSegredoDoPedido(
          request,
          "authorization",
          lerAmbiente("CRON_SECRET"),
          { aparar: true },
        );
        if (conferido === "sem_segredo") {
          return new Response("Cron secret not configured", { status: 503 });
        }
        if (conferido !== "ok") {
          const negado = await checkRateLimit(
            `evolution-compensacoes:unauth:${getClientIp(request)}`,
            10,
            60,
          );
          if (!negado.allowed) return tooManyRequests(negado.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }
        const rl = await checkRateLimit("evolution-compensacoes:global", 30, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const { reconciliarCompensacoesPendentes } =
          await import("@/lib/atendimento/whatsapp.server");
        const r = await reconciliarCompensacoesPendentes();
        if (r.falhou) return Response.json({ ok: false }, { status: 503 });
        logger.info("[evolution-compensacoes] concluída", r);
        // ok só com a fila vazia de fato: lista cheia ou orçamento esgotado
        // (truncado) deixa pendências para a próxima rodada
        return Response.json({ ok: r.ficaram === 0 && !r.truncado, ...r }, { status: 200 });
      }),
    },
  },
});
