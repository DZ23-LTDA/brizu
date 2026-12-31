/**
 * Apaga na Stripe e no Google o que já foi apagado no Brizu.
 *
 * POST /api/public/hooks/apagar-fora
 * Chamado pelo pg_cron a cada 10 min (migração 20261124003391, rotina brizu-apagar-fora) com Bearer CRON_SECRET. Desligada em
 * private.brizu_apagar_em_terceiros, não faz nada e responde 200. O que falha cinco vezes seguidas responde 503 (alerta no
 * monitoramento). Falha fechada: sem segredo configurado, não roda.
 *
 * A mesma rodada avisa a dona e a sócia sobre quem da equipe pediu para excluir a conta (20261124003521). Isso não depende da
 * chave acima, e uma parte falhar não impede a outra.
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

export const Route = createFileRoute("/api/public/hooks/apagar-fora")({
  server: {
    handlers: {
      POST: vigiada("brizu-apagar-fora", async ({ request }) => {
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
          const negado = await checkRateLimit(`apagar-fora:unauth:${getClientIp(request)}`, 10, 60);
          if (!negado.allowed) return tooManyRequests(negado.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }
        const rl = await checkRateLimit("apagar-fora:global", 12, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        let avisos: { enviados: number; falhas: number } | null = null;
        try {
          const { avisarGestaoDasSaidas } = await import("@/lib/lgpd/avisos-de-saida.server");
          avisos = await avisarGestaoDasSaidas();
        } catch (erro) {
          logger.warn("[saida-da-equipe] avisos não conferidos", {
            erro: resumoDoErro(erro),
          });
        }
        const avisosOk = avisos !== null && avisos.falhas === 0;

        try {
          const { apagarForaDoBrizu } = await import("@/lib/lgpd/apagar-fora.server");
          const r = await apagarForaDoBrizu();
          logger.info("[apagar-fora] rodada concluída", r);
          return Response.json(
            { ok: r.com_falha === 0 && avisosOk, ...r, avisos_de_saida: avisos },
            { status: r.com_falha === 0 && avisosOk ? 200 : 503 },
          );
        } catch (erro) {
          logger.warn("[apagar-fora] falhou", {
            erro: resumoDoErro(erro),
          });
          return Response.json({ ok: false }, { status: 503 });
        }
      }),
    },
  },
});
