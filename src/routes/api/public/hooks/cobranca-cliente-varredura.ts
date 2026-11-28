import { createFileRoute } from "@tanstack/react-router";
import { logger } from "@/lib/logger";

/**
 * Varredura da cobrança do cliente final (B11.3), chamada a cada minuto pelo
 * pg_cron com o segredo do Vault. Ver src/lib/quest/cobranca-cliente-varredura.server.ts.
 */
export const Route = createFileRoute("/api/public/hooks/cobranca-cliente-varredura")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const segredo = request.headers.get("x-cron-secret") || "";
        const esperado = process.env.CRON_SECRET || "";
        const { timingSafeEqual } = await import("crypto");
        const a = Buffer.from(segredo);
        const b = Buffer.from(esperado);
        if (!esperado || a.length !== b.length || !timingSafeEqual(a, b)) {
          return new Response("Unauthorized", { status: 401 });
        }

        const { stripeDeProducaoBloqueada } = await import("@/lib/quest/cobranca-cliente.server");
        if (stripeDeProducaoBloqueada()) {
          return Response.json({ ok: false, motivo: "stripe_producao_bloqueada" }, { status: 503 });
        }
        try {
          const { varrerCobrancasDoCliente, clienteStripeDaCobranca } =
            await import("@/lib/quest/cobranca-cliente-varredura.server");
          const resumo = await varrerCobrancasDoCliente({ stripe: clienteStripeDaCobranca() });
          // pendência = algo ficou para o próximo minuto (não é sucesso completo)
          return Response.json({ ok: resumo.pendencias === 0, ...resumo });
        } catch (e) {
          logger.error("[cobranca-varredura] falhou", { erro: (e as Error).message });
          return Response.json({ ok: false }, { status: 500 });
        }
      },
    },
  },
});
