/**
 * O dinheiro da assinatura voltou para quem pagou? Pergunta sempre o estado atual à Stripe, nunca o do evento: aviso
 * repetido ou fora de ordem dá a mesma resposta. Falha na consulta é erro para quem chamou, nunca "voltou".
 */
import type Stripe from "stripe";
import {
  devolucoesDaAssinatura,
  devolvidaSoPorAqui,
  idDe,
} from "@/lib/financeiro/billing/devolucoes-registradas.server";

export type MotivoDoDesfazimento = "estorno_total" | "contestacao_aberta" | "contestacao_perdida";
export type PagamentoDesfeito = { motivo: MotivoDoDesfazimento; referencia: string };
/** Contestação perdida de um período que já passou: não muda o plano, mas o valor fica registrado. Datas em segundos. */
export type PerdaAnterior = { referencia: string; valor: number; inicio: number; fim: number };

/** `warning_*` é consulta do banco emissor, que ainda não virou contestação; `prevented` não chegou a virar. */
const ENCERRADA_SEM_PERDA = new Set([
  "won",
  "prevented",
  "warning_needs_response",
  "warning_under_review",
  "warning_closed",
]);

type LinhaDeFatura = {
  proration?: boolean;
  parent?: { subscription_item_details?: { proration?: boolean } | null } | null;
};

/** Linha de acerto de troca de plano (campo antigo da linha ou, nas versões novas da API, em `parent`). */
export function ehProporcional(linha: LinhaDeFatura): boolean {
  return !!(linha.proration || linha.parent?.subscription_item_details?.proration);
}

type FaturaPaga = { assinatura: string; inicio: number; fim: number };

/** Faturas de assinatura pagas por esta cobrança. Vazio quando ela não é de fatura (ex.: pagamento do cliente final). */
async function faturasDaCobranca(
  stripe: Stripe,
  cobranca: Pick<Stripe.Charge, "id" | "payment_intent"> | string,
): Promise<FaturaPaga[]> {
  const pi = idDe(
    (typeof cobranca === "string" ? await stripe.charges.retrieve(cobranca) : cobranca)
      .payment_intent,
  );
  if (!pi) return [];
  const achadas: FaturaPaga[] = [];
  for await (const p of stripe.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: pi },
    expand: ["data.invoice"],
    limit: 100,
  })) {
    if (typeof p.invoice === "string" || !("parent" in p.invoice)) continue;
    const assinatura = idDe(p.invoice.parent?.subscription_details?.subscription);
    if (!assinatura) continue;
    const linhas = p.invoice.lines.data;
    const linha = linhas.find((l) => !ehProporcional(l)) ?? linhas[0];
    achadas.push({
      assinatura,
      inicio: linha?.period.start ?? p.invoice.created,
      fim: linha?.period.end ?? p.invoice.created,
    });
  }
  return achadas;
}

export async function assinaturasDaCobranca(
  stripe: Stripe,
  cobranca: Pick<Stripe.Charge, "id" | "payment_intent"> | string,
): Promise<string[]> {
  return [...new Set((await faturasDaCobranca(stripe, cobranca)).map((f) => f.assinatura))];
}

/** A fatura que paga o período de agora: com valor e com linha, que não seja acerto, em vigor hoje. */
async function faturaDoPeriodo(stripe: Stripe, assinatura: string): Promise<Stripe.Invoice | null> {
  const agora = Date.now() / 1000;
  for await (const f of stripe.invoices.list({
    subscription: assinatura,
    status: "paid",
    limit: 100,
  })) {
    const vale = f.lines.data.some(
      (l) => !ehProporcional(l) && l.period.start <= agora && l.period.end > agora,
    );
    if (f.amount_paid > 0 && vale) return f;
  }
  return null;
}

/** Cobranças que pagaram a fatura; `null` no lugar da que não passou por cobrança. */
async function pagamentosDaFatura(
  stripe: Stripe,
  fatura: Stripe.Invoice,
): Promise<Array<string | null>> {
  const pagamentos: Array<string | null> = [];
  for await (const p of stripe.invoicePayments.list({
    invoice: fatura.id!,
    status: "paid",
    limit: 100,
  })) {
    pagamentos.push(idDe(p.payment.payment_intent));
  }
  return pagamentos;
}

/**
 * O pagamento que sustenta a assinatura foi desfeito?
 *  - contestação aberta, de qualquer período: sim, enquanto houver uma sem decisão;
 *  - contestação perdida: só a do período de agora. Perder a de um período anterior não cancela (decisão de 26/12/2026);
 *    o valor vai em `perdas`. Sem fatura paga do período de agora, a renovação está em processamento (o débito do Pix
 *    leva dias) ou falhou: aí a Stripe marca a assinatura como atrasada, e vale a cobrança de qualquer atraso;
 *  - estorno total: só o da fatura do período de agora. O parcial e o de período antigo não contam. O que a plataforma
 *    devolveu pela tela dela também não: ali ela escolheu o que acontece com o plano.
 */
export async function avaliarPagamentos(
  stripe: Stripe,
  sub: Pick<Stripe.Subscription, "id" | "customer">,
): Promise<{ desfeito: PagamentoDesfeito | null; perdas: PerdaAnterior[] }> {
  const perdas: PerdaAnterior[] = [];
  const cliente = idDe(sub.customer);
  if (!cliente) return { desfeito: null, perdas };
  const devolvidas = new Set<string>();
  const contestadas: Stripe.Charge[] = [];
  const estornadas: Stripe.Charge[] = [];
  for await (const c of stripe.charges.list({ customer: cliente, limit: 100 })) {
    if (c.refunded) estornadas.push(c);
    if (c.disputed) contestadas.push(c);
  }
  if (estornadas.length) {
    const devolucoes = await devolucoesDaAssinatura(sub.id);
    for (const c of estornadas) {
      const pi = idDe(c.payment_intent);
      if (pi && !(await devolvidaSoPorAqui(stripe, c.id, devolucoes))) devolvidas.add(pi);
    }
  }
  if (!devolvidas.size && !contestadas.length) return { desfeito: null, perdas };

  const fatura = await faturaDoPeriodo(stripe, sub.id);
  const pagamentos = fatura ? await pagamentosDaFatura(stripe, fatura) : [];
  let aberta: PagamentoDesfeito | null = null;
  let perdida: PagamentoDesfeito | null = null;
  for (const c of contestadas) {
    const paga = (await faturasDaCobranca(stripe, c)).find((f) => f.assinatura === sub.id);
    if (!paga) continue;
    for await (const d of stripe.disputes.list({ charge: c.id, limit: 100 })) {
      if (ENCERRADA_SEM_PERDA.has(d.status)) continue;
      if (d.status !== "lost") {
        aberta ??= { motivo: "contestacao_aberta", referencia: d.id };
      } else if (pagamentos.includes(idDe(c.payment_intent))) {
        perdida ??= { motivo: "contestacao_perdida", referencia: d.id };
      } else {
        perdas.push({ referencia: d.id, valor: d.amount, inicio: paga.inicio, fim: paga.fim });
      }
    }
  }
  const estornada =
    !!fatura && pagamentos.length > 0 && pagamentos.every((pi) => !!pi && devolvidas.has(pi));
  const estorno: PagamentoDesfeito | null = estornada
    ? { motivo: "estorno_total", referencia: fatura.id! }
    : null;
  // o que é definitivo vem antes do que ainda está em análise
  return { desfeito: perdida ?? estorno ?? aberta, perdas };
}

export async function pagamentoDesfeito(
  stripe: Stripe,
  sub: Pick<Stripe.Subscription, "id" | "customer">,
): Promise<PagamentoDesfeito | null> {
  return (await avaliarPagamentos(stripe, sub)).desfeito;
}
