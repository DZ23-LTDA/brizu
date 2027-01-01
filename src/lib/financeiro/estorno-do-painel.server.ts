/**
 * Estorno feito fora do Brizu, no painel da Stripe (20261124003311): webhook refund.* e varredura. São dois valores: o
 * que o cliente recebeu e o que saiu do estabelecimento, que só é debitado se o repasse for revertido
 * (docs.stripe.com/connect/destination-charges). Quem faz as contas é o banco (brizu_registrar_estorno_do_painel).
 */
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { buscarUmaVezPorHora } from "@/lib/financeiro/busca-por-hora.server";
import { alertar } from "@/lib/financeiro/cobranca-cliente-webhook.server";
import { logger } from "@/lib/infra/logger";

/** Divergência que reenviar não resolve: vira alerta. */
const REGRAS = [
  "REFUND_STRIPE_ID_MISMATCH",
  "REFUND_AMOUNT_MISMATCH",
  "REFUND_PAYMENT_INTENT_MISMATCH",
  "REFUND_TRANSFER_MISMATCH",
  "REFUND_OVER_BALANCE",
];

/** O gerador de tipos marca todo argumento como não nulo; estes aceitam NULL no SQL. */
const nuloNoSql = <T>(v: T | null) => v as T;

/** Quanto do repasse voltou. Nulo = a Stripe não disse, e supor zero deixaria no livro um valor que saiu. */
function repasseDevolvido(refund: Stripe.Refund): number | null {
  const reversao = refund.transfer_reversal;
  if (reversao === null) return 0;
  return typeof reversao === "object" ? reversao.amount : null;
}

/**
 * `refund` vem da Stripe com `transfer_reversal` expandido. Devolve false se a cobrança não é do Brizu. Lança em falha
 * transitória, também quando o pagamento ainda não foi confirmado aqui.
 */
export async function registrarEstornoDoPainel(
  stripe: Pick<Stripe, "paymentIntents">,
  refund: Stripe.Refund,
): Promise<boolean> {
  const pi =
    typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id;
  if (!pi) return false;
  const repasse = repasseDevolvido(refund);
  // a chave é o estorno: vários eventos (e a varredura) dão um alerta só
  const chave = { id: refund.id, type: "refund" };
  const { data, error } = await supabaseAdmin.rpc("brizu_registrar_estorno_do_painel", {
    _stripe_refund_id: refund.id,
    _payment_intent: pi,
    _amount_cents: refund.amount,
    _stripe_status: refund.status ?? "pending",
    _repasse_cents: nuloNoSql(repasse),
    _motivo: nuloNoSql(refund.failure_reason ?? null),
  });
  if (error) {
    const regra = REGRAS.find((r) => error.message.includes(r));
    const naoGravado = `ESTORNO_DO_PAINEL_NAO_GRAVADO:${error.message}`;
    if (!regra) throw new Error(naoGravado);
    await alertar(chave, `estorno_do_painel_${regra.toLowerCase()}`, {
      detalhe: { estorno: refund.id, cobranca: pi, valor: refund.amount, repasse },
    });
    // sem saber o repasse, a próxima leitura pode trazê-lo: avisa uma vez e segue tentando
    if (repasse === null) throw new Error(naoGravado);
    return true;
  }
  const linha = data?.[0];
  if (!linha) {
    // sem pagamento: ou não é do Brizu (assinatura), ou a confirmação dele ainda não chegou
    const dono = (await stripe.paymentIntents.retrieve(pi)).metadata?.brizu_pagamento;
    if (dono) throw new Error(`ESTORNO_DO_PAINEL_SEM_PAGAMENTO:${dono}`);
    return false;
  }
  if (linha.situacao === "FAILED" || linha.situacao === "CANCELED") {
    await alertar(chave, "estorno_do_painel_falhou", {
      shopId: linha.loja_id,
      pagamento: linha.pagamento_id,
      detalhe: {
        estorno: refund.id,
        valor: refund.amount,
        repasseARefazer: linha.repasse_a_refazer_cents,
      },
    });
  }
  return true;
}

/** Um que falha não impede os outros: a busca da próxima hora o encontra de novo. */
export async function conferirEstornosDoPainel(
  stripe: Pick<Stripe, "refunds" | "paymentIntents">,
  agora: number,
  manter: () => Promise<boolean>,
): Promise<{ registrados: number; falhas: number }> {
  const r = { registrados: 0, falhas: 0 };
  r.falhas += await buscarUmaVezPorHora({
    trava: "estornos-do-painel",
    agora,
    manter,
    listar: (gte) =>
      stripe.refunds.list({
        created: { gte },
        limit: 100,
        expand: ["data.transfer_reversal"],
      }),
    tratar: async (refund) => {
      if (refund.metadata?.brizu_estorno) return; // pedido no Brizu: conciliarEstornosAbertos cuida dele
      try {
        if (await registrarEstornoDoPainel(stripe, refund)) r.registrados++;
      } catch (e) {
        r.falhas++;
        logger.error("[estorno-do-painel] conferência falhou", undefined, {
          estorno: refund.id,
          erro: (e as Error).message,
        });
      }
    },
  });
  return r;
}
