/**
 * Encerra na Stripe as cobranças de quem deixou de ser a dona e termina as devoluções de mensalidade que pararam no meio.
 *
 * POST /api/public/hooks/encerrar-cobrancas, chamado pelo pg_cron a cada 10 min (migração 20261124003327). Repete o
 * que falhou logo depois da troca. 503 enquanto sobrar alguma: o monitoramento por código HTTP tem de ver.
 */
import { createFileRoute } from "@tanstack/react-router";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type { ConferenciaDasDevolucoes } from "@/lib/financeiro/billing/devolucao-do-plano.server";
import { logger } from "@/lib/infra/logger";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

export const Route = createFileRoute("/api/public/hooks/encerrar-cobrancas")({
  server: {
    handlers: {
      POST: vigiada("brizu-encerrar-cobrancas", async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response("Unauthorized", { status: 401 });
        }
        const { encerrarCobrancasPendentes } =
          await import("@/lib/financeiro/billing/encerrar-cobranca-anterior.server");
        const r = await encerrarCobrancasPendentes();
        let devolucoes: ConferenciaDasDevolucoes | null = null;
        try {
          const { conferirDevolucoes } =
            await import("@/lib/financeiro/billing/devolucao-do-plano.server");
          devolucoes = await conferirDevolucoes();
        } catch {
          logger.error("[encerrar-cobrancas] devoluções de mensalidade não conferidas");
        }
        const ok =
          !r.falhou && r.ficaram === 0 && devolucoes?.falhas === 0 && devolucoes.pendentes === 0;
        return Response.json({ ok, ...r, devolucoes }, { status: ok ? 200 : 503 });
      }),
    },
  },
});
