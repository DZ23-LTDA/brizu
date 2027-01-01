/**
 * Outbox Consumer Cron — processes pending outbox events.
 *
 * Called on a schedule (e.g., every 5 seconds via Nitro server plugin,
 * or by an external cron hitting this endpoint).
 *
 * Security: protected by CRON_SECRET header.
 */

import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/infra/logger";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { nadaSaiu, somaDeFalhas, vigiada } from "@/lib/infra/rotina-vigiada.server";

// ok: true não basta aqui: falha por dentro não conta como terminou bem
const ROTINA = {
  nome: "barber-outbox-process",
  falhou: (c: Record<string, unknown>) => {
    const r = c.resgates as { mensagens?: number; links?: number; falhas?: number } | null;
    return nadaSaiu(c.avisos) || r == null || (Number(r.falhas) > 0 && !r.mensagens && !r.links);
  },
  falhas: (c: Record<string, unknown>) =>
    somaDeFalhas(
      (c.avisos as { desistidos?: number } | null)?.desistidos,
      (c.resgates as { falhas?: number } | null)?.falhas,
    ),
};

export const Route = createFileRoute("/api/cron/outbox-process")({
  server: {
    handlers: {
      POST: vigiada(ROTINA, async ({ request }) => {
        const json = () => ({ "Content-Type": "application/json" });

        // Verify cron secret. Fails CLOSED: a missing or blank CRON_SECRET must
        // reject, never wave the request through. Compared in constant time so
        // the secret cannot be recovered byte-by-byte from response timing.
        if (
          conferirSegredoDoPedido(request, "authorization", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
            status: 401,
            headers: json(),
          });
        }

        // fila própria, ao lado: falha ou lentidão aqui não segura as mensagens, nem o contrário
        const envioDosAvisos = import("@/lib/avisos/avisos-por-email.server")
          .then((m) => m.enviarAvisosPendentes())
          .catch((e: unknown) => {
            logger.error("[avisos] rotina falhou", { erro: (e as Error).message });
            return null;
          });
        const resgates = import("@/lib/conta/resgate.server")
          .then((m) => m.cuidarDosResgates())
          .catch((e: unknown) => {
            logger.error("[resgate] rotina falhou", { erro: (e as Error).message });
            return null;
          });

        try {
          const { processOutboxBatch, getOutboxStats } =
            await import("@/lib/realtime/outbox-consumer.server");
          await import("@/lib/realtime/channel-handlers.server"); // Register all channel handlers
          const batchSize = 10;
          const processed = await processOutboxBatch(batchSize);
          const stats = await getOutboxStats();

          logger.info("outbox_cron_processed", { processed, stats });

          return new Response(
            JSON.stringify({
              ok: true,
              processed,
              avisos: await envioDosAvisos,
              resgates: await resgates,
              stats: {
                pending: stats.pending,
                processing: stats.processing,
                failed: stats.failed,
                dead_letter: stats.dead_letter,
              },
            }),
            { status: 200, headers: json() },
          );
        } catch (err) {
          logger.error("outbox_cron_error", err);
          await Promise.all([envioDosAvisos, resgates]);
          return new Response(JSON.stringify({ ok: false, error: "internal_error" }), {
            status: 500,
            headers: json(),
          });
        }
      }),
    },
  },
});
