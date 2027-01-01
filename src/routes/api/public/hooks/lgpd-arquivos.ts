/**
 * Arquivos de fichas anonimizadas (LGPD).
 *
 * POST /api/public/hooks/lgpd-arquivos
 * Chamado pelo pg_cron a cada 10 min (migração 20261124002620, rotina
 * brizu-lgpd-arquivos) com Bearer CRON_SECRET.
 *
 * A anonimização põe na fila as fotos de antes e depois e as pastas das
 * conversas, e o servidor tenta apagá-las logo depois. O que não terminou
 * (Storage fora, pasta grande) fica na fila, e esta rotina continua até
 * esvaziar: nenhum arquivo de ficha anonimizada depende de outra
 * anonimização para sair. Fila que não esvazia responde 503 (alerta no
 * monitoramento), e fila que nem pôde ser lida também. Falha fechada: sem
 * segredo configurado, não roda.
 *
 * Na mesma rodada saem os avisos de prazo dos Pedidos LGPD (migração
 * 20261124003507). Aviso que não chegou a ninguém não é erro da rotina: volta
 * depois de uma espera, e a plataforma vê. Não conseguir ler a lista é 503.
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import type { StorageDosArquivos } from "@/lib/lgpd/arquivos-lgpd.server";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

export const Route = createFileRoute("/api/public/hooks/lgpd-arquivos")({
  server: {
    handlers: {
      POST: vigiada("brizu-lgpd-arquivos", async ({ request }) => {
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
            `lgpd-arquivos:unauth:${getClientIp(request)}`,
            10,
            60,
          );
          if (!negado.allowed) return tooManyRequests(negado.retryAfter);
          return new Response("Unauthorized", { status: 401 });
        }
        const rl = await checkRateLimit("lgpd-arquivos:global", 12, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { drenarFila } = await import("@/lib/lgpd/arquivos-lgpd.server");
        const r = await drenarFila(
          (fn, args) => supabaseAdmin.rpc(fn as never, args as never),
          supabaseAdmin.storage as unknown as StorageDosArquivos,
          10,
        );
        const { enviarAvisosDePrazo } = await import("@/lib/lgpd/avisos-de-prazo.server");
        const avisos = await enviarAvisosDePrazo((fn, args) =>
          supabaseAdmin.rpc(fn as never, args as never),
        );
        const { enviarAvisosDeCorrecao } = await import("@/lib/lgpd/aviso-de-correcao.server");
        const correcoes = await enviarAvisosDeCorrecao((fn, args) =>
          supabaseAdmin.rpc(fn as never, args as never),
        );
        logger.info("[lgpd-arquivos] rodada concluída", { ...r, avisos, correcoes });
        // fila que não se lê ou que não esvaziou é alerta (503), nunca sucesso
        const ok = r.ficaram === 0 && !r.falhou && !avisos.falhou && !correcoes.falhou;
        return Response.json({ ok, ...r, avisos, correcoes }, { status: ok ? 200 : 503 });
      }),
    },
  },
});
