/**
 * Encerra na Stripe a cobrança de quem deixou de ser a dona (migração 20261124003327).
 *
 * A pendência nasce no banco, na mesma transação da troca. Aqui cada uma é levada até o fim, logo depois da troca
 * e pela rotina de 10 minutos:
 *  - período pago: a assinatura deixa de renovar (cancelamento no fim do período), sem devolver nem cobrar nada;
 *  - fatura em aberto (atraso, renovação ainda não paga, Pix sem autorização): cancela já e anula a fatura, porque
 *    não há período pago a honrar e as novas tentativas cobrariam quem saiu;
 *  - nos dois casos, toda fatura que ficou em aberto é anulada, inclusive de períodos anteriores;
 *  - sessão de checkout aberta: expira. Se já virou assinatura, ela entra na fila.
 * Só conclui depois de reler a Stripe. Falha fica pendente, com nova tentativa e aviso à plataforma.
 */
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { avisarQuemSaiu } from "@/lib/financeiro/billing/aviso-a-quem-saiu.server";
import { createStripeClient, type StripeEnv } from "@/lib/financeiro/stripe.server";
import { logger } from "@/lib/infra/logger";

type Pendencia = {
  id: string;
  reserva: string;
  shop_id: string;
  nome_da_loja: string | null;
  anterior: string;
  ambiente: string;
  tipo: string;
  referencia: string;
  tentativas: number;
};
type Desfecho = { dispensar?: boolean; assinatura?: string };

/** Da 3ª tentativa em diante a plataforma precisa olhar (o painel de cobrança mostra o que fazer). */
const TENTATIVAS_ATE_O_ALERTA = 3;

/** O banco segura a volta da loja por um minuto a cada escrita: ela termina, ou desiste, bem antes. */
const ESCRITA = { timeout: 15_000, maxNetworkRetries: 0 } as const;

const sumiu = (e: unknown) => (e as { code?: string }).code === "resource_missing";
const terminou = (a: Stripe.Subscription) =>
  a.status === "canceled" || a.status === "incomplete_expired";

async function segueAEncerrar(p: Pendencia): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("brizu_cobranca_segue_a_encerrar", {
    _id: p.id,
    _reserva: p.reserva,
  });
  if (error) throw new Error("banco_indisponivel");
  return data === true;
}

/** O período corrente está pago? Não está se a última fatura ainda pode ser cobrada. */
function periodoPago(a: Stripe.Subscription): boolean {
  if (a.status !== "active" && a.status !== "trialing") return false;
  const fatura = typeof a.latest_invoice === "object" ? a.latest_invoice : null;
  return fatura?.status !== "open" && fatura?.status !== "draft";
}

async function anularFaturasAbertas(stripe: Stripe, assinatura: string): Promise<void> {
  for await (const fatura of stripe.invoices.list({
    subscription: assinatura,
    status: "open",
    limit: 100,
  })) {
    if (fatura.id) await stripe.invoices.voidInvoice(fatura.id);
  }
}

async function encerrarAssinatura(stripe: Stripe, p: Pendencia): Promise<Desfecho> {
  let consultadoEm = "";
  const ler = () => {
    consultadoEm = new Date().toISOString();
    return stripe.subscriptions.retrieve(p.referencia, { expand: ["latest_invoice"] });
  };
  let atual: Stripe.Subscription;
  try {
    atual = await ler();
  } catch (e) {
    if (sumiu(e)) return {};
    throw e;
  }
  const daLoja = atual.metadata?.shop_id || atual.metadata?.shopId;
  if (daLoja && daLoja !== p.shop_id) throw new Error("assinatura_de_outra_loja");
  if (!(await segueAEncerrar(p))) return { dispensar: true };

  if (!terminou(atual)) {
    if (!periodoPago(atual)) {
      await stripe.subscriptions.cancel(
        p.referencia,
        { prorate: false, invoice_now: false },
        ESCRITA,
      );
    } else if (!atual.cancel_at_period_end) {
      await stripe.subscriptions.update(p.referencia, { cancel_at_period_end: true }, ESCRITA);
    }
    atual = await ler();
    // o período pode ter virado entre a leitura e a escrita: com fatura nova em aberto, a próxima rodada cancela
    if (!terminou(atual) && (!atual.cancel_at_period_end || !periodoPago(atual))) {
      throw new Error("nao_confirmado");
    }
  }
  // também com o período pago: uma fatura mais antiga em aberto ainda seria cobrada de quem saiu
  await anularFaturasAbertas(stripe, p.referencia);

  // o webhook recusa a assinatura de quem não é a dona: sem isto, o espelho diria que ela ainda cobra
  const { error } = await supabaseAdmin
    .from("stripe_subscriptions")
    .update({
      status: atual.status,
      cancel_at_period_end: atual.cancel_at_period_end,
      consultado_em: consultadoEm,
      updated_at: new Date().toISOString(),
    })
    .eq("stripe_subscription_id", p.referencia);
  if (error) throw new Error("espelho_nao_gravado");
  return {};
}

async function encerrarSessao(stripe: Stripe, p: Pendencia): Promise<Desfecho> {
  let sessao: Stripe.Checkout.Session;
  try {
    sessao = await stripe.checkout.sessions.retrieve(p.referencia);
  } catch (e) {
    if (sumiu(e)) return {};
    throw e;
  }
  if (sessao.status === "expired") return {};
  const quem = sessao.metadata?.userId;
  if (!quem) throw new Error("sessao_sem_pessoa");
  // a intenção é uma por loja: a sessão pode ser da nova dona, ou a loja pode ter voltado para quem saiu
  if (quem !== p.anterior || !(await segueAEncerrar(p))) return { dispensar: true };
  if (sessao.status === "complete") {
    const assinatura =
      typeof sessao.subscription === "string" ? sessao.subscription : sessao.subscription?.id;
    if (!assinatura) throw new Error("sessao_paga_sem_assinatura");
    return { assinatura };
  }
  // se ela pagar neste instante, a Stripe recusa expirar e a próxima tentativa encontra a assinatura
  await stripe.checkout.sessions.expire(p.referencia, undefined, ESCRITA);
  return {};
}

/**
 * Evento da Stripe de uma assinatura que não é da dona de agora. Atualiza o espelho e, se ela ainda cobra quem saiu,
 * devolve à fila: a renovação pode ter sido religada, ou o checkout pago no último instante. A loja nunca muda aqui.
 * Devolve false quando a pessoa nunca foi a dona desta loja numa troca registrada.
 */
export async function assinaturaDeQuemSaiu(
  a: Stripe.Subscription,
  de: { shopId: string; anterior: string; ambiente: StripeEnv; consultadoEm: string },
): Promise<boolean> {
  const espelho = await supabaseAdmin
    .from("stripe_subscriptions")
    .update({
      status: a.status,
      cancel_at_period_end: a.cancel_at_period_end ?? false,
      consultado_em: de.consultadoEm,
      updated_at: new Date().toISOString(),
    })
    .eq("stripe_subscription_id", a.id)
    .eq("user_id", de.anterior);
  if (espelho.error) throw new Error("stripe_webhook_espelho_falhou");
  if (terminou(a) || a.cancel_at_period_end) return true;
  const { data, error } = await supabaseAdmin.rpc("brizu_reabrir_cobranca_a_encerrar", {
    _shop_id: de.shopId,
    _anterior: de.anterior,
    _ambiente: de.ambiente,
    _assinatura: a.id,
  });
  if (error) throw new Error("stripe_webhook_pendencia_falhou");
  return data === true;
}

type Resultado = { falhou: boolean; encerradas: number; ficaram: number; alertas: number };

/** Leva até o fim as cobranças vencidas da fila: as de uma loja, logo depois da troca, ou todas. */
export async function encerrarCobrancasPendentes(shopId?: string): Promise<Resultado> {
  const r: Resultado = { falhou: false, encerradas: 0, ficaram: 0, alertas: 0 };
  const { data, error } = await supabaseAdmin.rpc("brizu_reservar_cobrancas_a_encerrar", {
    _shop_id: shopId,
  });
  if (error) {
    logger.error("[cobranca-anterior] não leu a fila", { codigo: error.code });
    return { ...r, falhou: true };
  }
  const avisos: Promise<void>[] = [];
  for (const p of data ?? []) {
    let desfecho: Desfecho = {};
    let erro: string | undefined;
    try {
      const stripe = createStripeClient(p.ambiente as StripeEnv);
      desfecho =
        p.tipo === "sessao" ? await encerrarSessao(stripe, p) : await encerrarAssinatura(stripe, p);
    } catch (e) {
      const { code, message, type } = e as { code?: string; message?: string; type?: string };
      // da Stripe vai só o código: a mensagem dela pode citar dado de quem paga
      erro = type ? (code ?? type) : (message ?? "erro");
    }
    const baixa = await supabaseAdmin.rpc("brizu_concluir_cobranca_a_encerrar", {
      _id: p.id,
      _reserva: p.reserva,
      _erro: erro,
      _dispensar: desfecho.dispensar,
      _assinatura: desfecho.assinatura,
    });
    if (!erro && !baixa.error && baixa.data === true) {
      r.encerradas++;
      if (p.tipo === "assinatura" && !desfecho.dispensar) {
        avisos.push(avisarQuemSaiu(p.anterior, p.nome_da_loja));
      }
      continue;
    }
    r.ficaram++;
    const detalhes = {
      loja: p.shop_id,
      referencia: p.referencia,
      tentativas: p.tentativas,
      erro: erro ?? "baixa_nao_gravada",
    };
    if (p.tentativas >= TENTATIVAS_ATE_O_ALERTA) {
      r.alertas++;
      logger.error(
        "[cobranca-anterior] ALERTA: quem deixou de ser a dona ainda pode ser cobrada",
        detalhes,
      );
    } else {
      logger.warn("[cobranca-anterior] não encerrou; a rotina tenta de novo", detalhes);
    }
  }
  await Promise.all(avisos);
  return r;
}
