import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";

/**
 * Varredura da cobrança do cliente final (B11.3), chamada a cada minuto pelo
 * pg_cron com o segredo do Vault. Ver src/lib/financeiro/cobranca-cliente-varredura.server.ts.
 */
export const Route = createFileRoute("/api/public/hooks/cobranca-cliente-varredura")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response("Unauthorized", { status: 401 });
        }

        // por último: um provedor de e-mail lento não atrasa pagamento nem comprovante
        const enviarComunicados = () =>
          import("@/lib/plataforma/comunicado-por-email.server")
            .then((m) => m.enviarComunicadosPendentes())
            .catch((e: unknown) => {
              logger.error("[comunicado-email] rotina falhou", { erro: (e as Error).message });
              return null;
            });

        const { stripeDeProducaoBloqueada } =
          await import("@/lib/financeiro/cobranca-cliente.server");
        if (stripeDeProducaoBloqueada()) {
          // o aviso de parada não depende da cobrança
          await enviarComunicados();
          return Response.json({ ok: false, motivo: "stripe_producao_bloqueada" }, { status: 503 });
        }
        // depois da cobrança, para um provedor de e-mail lento não atrasar os pagamentos
        const enviarComprovantes = () =>
          import("@/lib/financeiro/comprovante-por-email.server")
            .then((m) => m.enviarComprovantesPendentes())
            .catch((e: unknown) => {
              logger.error("[comprovante-email] rotina falhou", { erro: (e as Error).message });
              return null;
            });
        try {
          const { varrerCobrancasDoCliente, clienteStripeDaCobranca } =
            await import("@/lib/financeiro/cobranca-cliente-varredura.server");
          const resumo = await varrerCobrancasDoCliente({ stripe: clienteStripeDaCobranca() });
          const comprovantes = await enviarComprovantes();
          // pendência = algo ficou para o próximo minuto (não é sucesso completo)
          const comunicados = await enviarComunicados();
          return Response.json({
            ok: resumo.pendencias === 0,
            ...resumo,
            comprovantes,
            comunicados,
          });
        } catch (e) {
          logger.error("[cobranca-varredura] falhou", { erro: (e as Error).message });
          await enviarComprovantes();
          await enviarComunicados();
          return Response.json({ ok: false }, { status: 500 });
        }
      },
    },
  },
});
