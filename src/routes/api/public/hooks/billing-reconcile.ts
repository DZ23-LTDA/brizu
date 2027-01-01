import { logger } from "@/lib/infra/logger";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  updateSubscriptionState,
  toBillingCycle,
} from "@/lib/financeiro/billing/subscription-state.server";
import { CARENCIA_DIAS } from "@/lib/financeiro/billing/trial";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

export const Route = createFileRoute("/api/public/hooks/billing-reconcile")({
  server: {
    handlers: {
      POST: vigiada("brizu-rotina-cobranca", async ({ request }) => {
        // 1. Auth check
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response("Unauthorized", { status: 401 });
        }

        // 2. Reconciliacao Pix/Woovi (pendentes das ultimas 72h).
        // Substitui a varredura MisticPay. Pergunta a Woovi o estado real e
        // aplica a mesma transicao do webhook -- inclusive a ativacao do plano.
        // QR substituido ainda nao invalidado na Woovi (qrsPendentes > 0) ou
        // invalidacao que nem rodou NAO e sucesso: o QR antigo pode ser pago
        // (PLANO-BRIZU R17.2; o roteiro de deploy, etapa 6.5, le isto).
        let pix = {
          checked: 0,
          updated: 0,
          failed: 0,
          qrsPendentes: 0,
          invalidacaoFalhou: false,
          semAtivar: 0,
          retomadaFalhou: false,
        };
        let pixUnavailable = false;
        try {
          const billing = await import("@/lib/financeiro/billing.server");
          pix = await billing.reconcilePendingPixCharges();
        } catch {
          // Dunning permanece independente, mas reconciliação incompleta não é sucesso.
          pixUnavailable = true;
          logger.error("[billing-reconcile] reconciliacao Pix indisponivel");
        }

        // 3. Concessões com prazo vencido, antes do atraso: quem paga volta ao plano pago
        let concessoes = { encerradas: 0, falhas: 0 };
        let concessoesIndisponiveis = false;
        try {
          const { encerrarVencidas } = await import("@/lib/plataforma/concessao.server");
          concessoes = await encerrarVencidas();
        } catch {
          concessoesIndisponiveis = true;
          logger.error("[billing-reconcile] concessoes vencidas indisponiveis");
        }

        // 4. Aviso que se perdeu: assinaturas, estornos e contestações, antes do atraso. Falhar aqui não corta ninguém.
        let assinaturas = { conferidas: 0, sincronizadas: 0, falhas: 0, pendentes: 0 };
        let assinaturasIndisponiveis = false;
        try {
          const { conferirAssinaturas } =
            await import("@/lib/financeiro/billing/conferencia-assinaturas.server");
          assinaturas = await conferirAssinaturas();
        } catch {
          assinaturasIndisponiveis = true;
          logger.error("[billing-reconcile] conferencia das assinaturas indisponivel");
        }
        let estornosPix = { conferidos: 0, estornados: 0, falhas: 0, pendentes: 0 };
        let estornosPixIndisponiveis = false;
        try {
          const { conferirEstornosDoPix } = await import("@/lib/financeiro/billing.server");
          estornosPix = await conferirEstornosDoPix();
        } catch {
          estornosPixIndisponiveis = true;
          logger.error("[billing-reconcile] conferencia dos estornos de Pix indisponivel");
        }

        // 5. Expiration Logic (Dunning)
        const now = new Date().toISOString();
        const { data: expiredShops, error: shopsError } = await supabaseAdmin
          .from("shops")
          .select("id, plan, plan_cycle, plan_expires_at")
          .eq("plan_status", "active")
          .lt("plan_expires_at", now);

        // A carência de 3 dias (agenda no painel, agendamento online pausado) e
        // a passagem a Vitrine são calculadas no banco desde o vencimento
        // (private.brizu_plano_acesso). Aqui só se registra o atraso depois da
        // carência — marcar antes disputaria com a renovação da Stripe, que
        // confirma o pagamento minutos depois do vencimento.
        const dunning = { updated: 0, failed: 0 };
        for (const shop of shopsError ? [] : (expiredShops ?? [])) {
          const fimDaCarencia =
            new Date(shop.plan_expires_at!).getTime() + CARENCIA_DIAS * 24 * 3600 * 1000;
          if (Date.now() <= fimDaCarencia) continue;
          try {
            // condicional e atômico: só grava se a loja AINDA está ativa com
            // este vencimento (uma renovação no meio da rotina vence)
            const r = await updateSubscriptionState({
              shopId: shop.id,
              status: "past_due",
              plan: shop.plan || "starter",
              cycle: toBillingCycle(shop.plan_cycle),
              gateway: "manual",
              expiresAt: shop.plan_expires_at,
              metadata: { dunning: "carencia_encerrada" },
              atomico: {
                inicioPeriodo: shop.plan_expires_at,
                fimPeriodo: shop.plan_expires_at,
                esperado: { status: "active", vencimento: shop.plan_expires_at! },
              },
            });
            if ((r as { skipped?: boolean } | undefined)?.skipped) continue;
            dunning.updated++;
          } catch {
            dunning.failed++;
            logger.error("[billing-reconcile] persistencia do dunning incompleta");
          }
        }

        // 6. Lembretes ao dono: 2 dias antes do vencimento e nos 3 dias de carência
        let lembretes = { verificadas: 0, enviados: 0, falhas: 0, semCanal: 0 };
        let lembretesIndisponiveis = false;
        try {
          const { enviarLembretesCobranca } =
            await import("@/lib/financeiro/billing/lembretes-cobranca.server");
          lembretes = await enviarLembretesCobranca();
        } catch {
          lembretesIndisponiveis = true;
          logger.error("[billing-reconcile] lembretes de cobranca indisponiveis");
        }

        // 7. Fim do teste grátis: 3 dias antes, na véspera e no dia
        let teste = { verificadas: 0, enviados: 0, falhas: 0, semCanal: 0 };
        let testeIndisponivel = false;
        try {
          const { enviarLembretesDoTeste } =
            await import("@/lib/financeiro/billing/lembretes-do-teste.server");
          teste = await enviarLembretesDoTeste();
        } catch {
          testeIndisponivel = true;
          logger.error("[billing-reconcile] lembretes do teste indisponiveis");
        }

        const success =
          !pixUnavailable &&
          pix.failed === 0 &&
          pix.qrsPendentes === 0 &&
          !pix.invalidacaoFalhou &&
          pix.semAtivar === 0 &&
          !pix.retomadaFalhou &&
          !concessoesIndisponiveis &&
          concessoes.falhas === 0 &&
          !assinaturasIndisponiveis &&
          assinaturas.falhas === 0 &&
          assinaturas.pendentes === 0 &&
          !estornosPixIndisponiveis &&
          estornosPix.falhas === 0 &&
          estornosPix.pendentes === 0 &&
          !shopsError &&
          dunning.failed === 0 &&
          !lembretesIndisponiveis &&
          lembretes.falhas === 0 &&
          !testeIndisponivel &&
          teste.falhas === 0;
        return Response.json(
          {
            success,
            pix,
            concessoes,
            assinaturas,
            estornosPix,
            dunning,
            lembretes,
            lembretesDoTeste: teste,
            pixUnavailable,
            concessoesIndisponiveis,
            assinaturasIndisponiveis,
            estornosPixIndisponiveis,
            dunningUnavailable: Boolean(shopsError),
            lembretesIndisponiveis,
            lembretesDoTesteIndisponiveis: testeIndisponivel,
          },
          { status: success ? 200 : 503 },
        );
      }),
    },
  },
});
