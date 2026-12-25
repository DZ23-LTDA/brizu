/**
 * Encerra na Stripe as cobranças de quem deixou de ser a dona.
 *
 * POST /api/public/hooks/encerrar-cobrancas, chamado pelo pg_cron a cada 10 min (migração 20261124003327). Repete o
 * que falhou logo depois da troca. 503 enquanto sobrar alguma: o monitoramento por código HTTP tem de ver.
 */
import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";

export const Route = createFileRoute("/api/public/hooks/encerrar-cobrancas")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response("Unauthorized", { status: 401 });
        }
        const { encerrarCobrancasPendentes } =
          await import("@/lib/financeiro/billing/encerrar-cobranca-anterior.server");
        const r = await encerrarCobrancasPendentes();
        const ok = !r.falhou && r.ficaram === 0;
        return Response.json({ ok, ...r }, { status: ok ? 200 : 503 });
      },
    },
  },
});
