/**
 * Envia, confere, guarda e cancela as notas fiscais das comandas.
 *
 * POST /api/public/hooks/notas-fiscais, chamado pelo pg_cron a cada minuto (migração 20261124003601). 503 enquanto
 * houver falha nossa, nota em conferência há mais de 24 horas ou cancelamento que ficou sem definição no último dia: o
 * monitoramento por código HTTP tem de ver.
 */
import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

export const Route = createFileRoute("/api/public/hooks/notas-fiscais")({
  server: {
    handlers: {
      POST: vigiada("brizu-notas-fiscais", async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response("Unauthorized", { status: 401 });
        }
        const { rodarNotasFiscais } = await import("@/lib/fiscal/rotina-das-notas.server");
        const r = await rodarNotasFiscais();
        const ok = r.falhas === 0 && r.presas === 0 && r.cancelamentosSemDefinicao === 0;
        return Response.json({ ok, ...r }, { status: ok ? 200 : 503 });
      }),
    },
  },
});
