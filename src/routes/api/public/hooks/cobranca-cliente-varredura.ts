import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { nadaSaiu, somaDeFalhas, vigiada } from "@/lib/infra/rotina-vigiada.server";

/**
 * Varredura da cobrança do cliente final (B11.3), chamada a cada minuto pelo
 * pg_cron com o segredo do Vault. Ver src/lib/financeiro/cobranca-cliente-varredura.server.ts.
 */
/** Comprovante, comunicado ou convite que estourou não derruba a cobrança (200), mas não é terminar bem. */
const ROTINA = {
  nome: "brizu-varredura-cobranca-cliente",
  falhou: (c: Record<string, unknown>) =>
    nadaSaiu(c.comprovantes) || nadaSaiu(c.comunicados) || nadaSaiu(c.retornos),
  falhas: (c: Record<string, unknown>) => {
    const de = (chave: string) => (c[chave] ?? {}) as { desistidos?: number; falhas?: number };
    return somaDeFalhas(
      de("comprovantes").desistidos,
      de("comunicados").desistidos,
      de("retornos").falhas,
    );
  },
};

export const Route = createFileRoute("/api/public/hooks/cobranca-cliente-varredura")({
  server: {
    handlers: {
      POST: vigiada(ROTINA, async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response("Unauthorized", { status: 401 });
        }

        // por último: um provedor lento não atrasa pagamento nem comprovante. Os dois ao mesmo tempo: um não espera o outro
        const enviarAvisos = async () => {
          const [comunicados, retornos] = await Promise.all([
            import("@/lib/plataforma/comunicado-por-email.server")
              .then((m) => m.enviarComunicadosPendentes())
              .catch((e: unknown) => {
                logger.error("[comunicado-email] rotina falhou", { erro: resumoDoErro(e) });
                return null;
              }),
            import("@/lib/atendimento/convite-de-retorno.server")
              .then((m) => m.enviarConvitesDeRetorno())
              .catch((e: unknown) => {
                logger.error("[convite-de-retorno] rotina falhou", { erro: resumoDoErro(e) });
                return null;
              }),
          ]);
          return { comunicados, retornos };
        };

        const { stripeDeProducaoBloqueada } =
          await import("@/lib/financeiro/cobranca-cliente.server");
        if (stripeDeProducaoBloqueada()) {
          // aviso e convite não dependem da cobrança
          await enviarAvisos();
          return Response.json({ ok: false, motivo: "stripe_producao_bloqueada" }, { status: 503 });
        }
        // depois da cobrança, para um provedor de e-mail lento não atrasar os pagamentos
        const enviarComprovantes = () =>
          import("@/lib/financeiro/comprovante-por-email.server")
            .then((m) => m.enviarComprovantesPendentes())
            .catch((e: unknown) => {
              logger.error("[comprovante-email] rotina falhou", { erro: resumoDoErro(e) });
              return null;
            });
        try {
          const { varrerCobrancasDoCliente, clienteStripeDaCobranca } =
            await import("@/lib/financeiro/cobranca-cliente-varredura.server");
          const resumo = await varrerCobrancasDoCliente({ stripe: clienteStripeDaCobranca() });
          const comprovantes = await enviarComprovantes();
          // pendência = algo ficou para o próximo minuto (não é sucesso completo)
          const avisos = await enviarAvisos();
          return Response.json({
            ok: resumo.pendencias === 0,
            ...resumo,
            comprovantes,
            ...avisos,
          });
        } catch (e) {
          logger.error("[cobranca-varredura] falhou", { erro: resumoDoErro(e) });
          await enviarComprovantes();
          await enviarAvisos();
          return Response.json({ ok: false }, { status: 500 });
        }
      }),
    },
  },
});
