/**
 * Relê o TXT dos domínios próprios já conferidos.
 *
 * POST /api/public/hooks/reconferir-dominios, chamado pelo pg_cron de hora em hora (migração
 * 20261124003755). 503 quando a fila não é lida ou uma reconferência não é gravada.
 */
import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

export const Route = createFileRoute("/api/public/hooks/reconferir-dominios")({
  server: {
    handlers: {
      POST: vigiada("brizu-reconferir-dominios", async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response("Unauthorized", { status: 401 });
        }
        const { reconferirDominios } = await import("@/lib/loja/reconferir-dominios.server");
        const r = await reconferirDominios();
        const ok = r.falhas === 0;
        return Response.json({ ok, ...r }, { status: ok ? 200 : 503 });
      }),
    },
  },
});
