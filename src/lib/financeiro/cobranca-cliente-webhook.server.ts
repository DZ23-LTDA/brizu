/**
 * B11.2 — fecha a cobrança do cliente final (customer_payments, provider STRIPE)
 * a partir dos eventos do Checkout que chegam ao webhook Stripe da PLATAFORMA.
 *
 * Contrato da sessão (B11.1, src/lib/financeiro/cobranca-cliente.server.ts): Checkout
 * `mode: payment` na conta da plataforma, cobrança de destino (on_behalf_of e
 * transfer_data.destination = subconta da loja), `metadata.brizu_pagamento` =
 * customer_payments.id (também no PaymentIntent e em client_reference_id). A
 * linha nasce PENDING, com valor, taxa e destino congelados.
 *
 * Regras:
 *  - Só age em sessão com `metadata.brizu_pagamento`; o resto (assinatura etc.)
 *    não é deste módulo e devolve `false`.
 *  - Confere sessão, valor, moeda e destino contra a linha. Divergência = alerta
 *    gravado e NADA marcado como pago.
 *  - Transições condicionais ao status lido (`.eq("status", lido)`): evento
 *    repetido não tem efeito, PAID nunca regride. Se a linha mudou no meio, lança
 *    erro — a rota devolve não-2xx e a Stripe reenvia.
 *  - Pago numa linha CANCELLED/EXPIRED/FAILED (corrida rara): grava PAID mesmo
 *    assim e registra alerta para conciliação. Dinheiro recebido nunca some.
 *  - Não mexe no agendamento (confirmação e reserva são da B11.3).
 *
 * Os alertas vão para payment_provider_events (provider "stripe_cliente_alerta",
 * processing_status "failed", processing_error = motivo), ANTES de qualquer
 * mudança de status: se a gravação do alerta falhar, nada muda e a Stripe reenvia.
 */
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";

const EVENTOS_COBRANCA_CLIENTE = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
] as const;

type StripeDoWebhook = Pick<Stripe, "paymentIntents" | "refunds">;

type Linha = {
  id: string;
  shop_id: string;
  status: string;
  provider: string;
  amount_cents: number;
  method: string;
  provider_checkout_session_id: string | null;
  stripe_destination_account: string | null;
  provider_payment_id: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** De onde um pagamento confirmado pode vir. CANCELLED/EXPIRED/FAILED geram alerta. */
const PAGAVEIS = ["PENDING", "PROCESSING", "CANCELLED", "EXPIRED", "FAILED"] as const;
const PAGO_COM_ALERTA = new Set(["CANCELLED", "EXPIRED", "FAILED"]);

function idDe(ref: string | { id: string } | null | undefined): string | null {
  if (!ref) return null;
  return typeof ref === "string" ? ref : ref.id;
}

export async function alertar(
  evento: Pick<Stripe.Event, "id" | "type"> | { id: string; type: string },
  motivo: string,
  dados: {
    shopId?: string | null;
    pagamento?: string | null;
    detalhe?: Record<string, unknown>;
    /** Distingue alertas do mesmo evento e motivo (ex.: vários estornos num charge.refunded). */
    item?: string | null;
  },
): Promise<void> {
  logger.error(`[cobranca-cliente/webhook] ALERTA de conciliação: ${motivo}`, undefined, {
    evento: evento.id,
    tipo: evento.type,
    pagamento: dados.pagamento ?? null,
    ...dados.detalhe,
  });
  const { error } = await supabaseAdmin.from("payment_provider_events").insert({
    provider: "stripe_cliente_alerta",
    // um alerta por evento e motivo: a reentrega do mesmo evento conflita (benigno)
    event_id: dados.item ? `${evento.id}:${dados.item}:${motivo}` : `${evento.id}:${motivo}`,
    event_type: evento.type,
    shop_id: dados.shopId ?? null,
    raw_payload: {
      pagamento: dados.pagamento ?? null,
      motivo,
      ...dados.detalhe,
    },
    processing_status: "failed",
    processing_error: motivo,
  });
  // 23505 = este alerta já foi gravado numa entrega anterior do mesmo evento
  if (error && (error as { code?: string }).code !== "23505") {
    throw new Error(`COBRANCA_ALERTA_NAO_GRAVADO:${error.message}`);
  }
}

async function lerLinha(pagamentoId: string): Promise<Linha | null> {
  const { data, error } = await supabaseAdmin
    .from("customer_payments")
    .select(
      "id, shop_id, status, provider, amount_cents, method, provider_checkout_session_id, stripe_destination_account, provider_payment_id",
    )
    .eq("id", pagamentoId)
    .maybeSingle();
  if (error) throw new Error(`COBRANCA_LEITURA_FALHOU:${error.message}`);
  return (data as unknown as Linha | null) ?? null;
}

/**
 * Guarda o e-mail digitado no pagamento para o comprovante por e-mail (20261124003273). Devolve false quando
 * falhou e vale a pena a Stripe reenviar. Nunca segura a confirmação: quem chama fecha o pagamento e SÓ
 * DEPOIS responde erro; na reentrega (linha já PAID) o e-mail é guardado de novo. Função ausente (migração
 * ainda não aplicada) não pede reenvio.
 */
async function guardarEmailDoPagador(
  pagamentoId: string,
  email: string | null | undefined,
): Promise<boolean> {
  if (!email) return true;
  const { error } = await supabaseAdmin.rpc("brizu_guardar_email_do_pagador", {
    _payment_id: pagamentoId,
    _email: email,
  });
  if (!error) return true;
  logger.warn("[cobranca] e-mail do pagador não guardado", { pagamento: pagamentoId });
  return error.code === "PGRST202";
}

/** Gravação condicional ao status lido. 0 linhas = mudou no meio: a Stripe reenvia. */
async function transicionar(
  linha: Linha,
  patch: Record<string, unknown>,
  contexto: string,
): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("customer_payments")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", linha.id)
    .eq("status", linha.status)
    .select("id");
  if (error) throw new Error(`COBRANCA_GRAVACAO_FALHOU:${contexto}:${error.message}`);
  if (!data || (data as unknown[]).length === 0) {
    throw new Error(`COBRANCA_STATUS_MUDOU:${contexto}:${linha.status}`);
  }
}

/** Meio pelo qual o cliente pagou, segundo a Stripe; null se ela não disser sem ambiguidade. */
function meioInformado(pi: Stripe.PaymentIntent): "CARD" | "PIX" | null {
  const charge = pi.latest_charge;
  const tipo =
    (charge && typeof charge !== "string" ? charge.payment_method_details?.type : undefined) ??
    (pi.payment_method_types?.length === 1 ? pi.payment_method_types[0] : undefined);
  if (tipo === "card") return "CARD";
  if (tipo === "pix") return "PIX";
  return null;
}

/**
 * Trata um evento do Checkout. Devolve `true` se a sessão é de cobrança de
 * cliente final (mesmo quando o efeito foi nenhum), `false` se não é deste módulo.
 * Lança erro em falha transitória (leitura, gravação, Stripe): a rota responde
 * não-2xx e a Stripe reenvia.
 */
export async function tratarEventoCobrancaCliente(
  evento: Stripe.Event,
  /** Criado só quando a sessão é deste módulo (evento de assinatura não exige chave). */
  stripe: () => StripeDoWebhook,
): Promise<boolean> {
  if (!(EVENTOS_COBRANCA_CLIENTE as readonly string[]).includes(evento.type)) return false;
  const sessao = evento.data.object as Stripe.Checkout.Session;
  const pagamentoId = sessao.metadata?.brizu_pagamento;
  if (!pagamentoId) return false; // checkout de assinatura e afins: não é daqui

  // A cobrança de destino nasce na conta da PLATAFORMA. Evento de uma subconta
  // (endpoint que também ouve contas conectadas) nunca é legítimo aqui: uma
  // sessão criada pela própria loja não pode marcar pago (nem pular a taxa).
  if (evento.account) {
    await alertar(evento, "evento_de_subconta", {
      pagamento: pagamentoId,
      detalhe: { sessao: sessao.id, conta: evento.account },
    });
    return true;
  }

  if (sessao.mode !== "payment" || !UUID.test(pagamentoId)) {
    await alertar(evento, "sessao_invalida", {
      pagamento: pagamentoId,
      detalhe: { sessao: sessao.id, modo: sessao.mode },
    });
    return true;
  }

  const linha = await lerLinha(pagamentoId);
  if (!linha) {
    await alertar(evento, "pagamento_inexistente", {
      pagamento: pagamentoId,
      detalhe: { sessao: sessao.id },
    });
    return true;
  }

  // a sessão tem de ser a desta linha (sem sessão gravada, vale a referência do cliente)
  const sessaoConfere = linha.provider_checkout_session_id
    ? linha.provider_checkout_session_id === sessao.id
    : sessao.client_reference_id === linha.id;
  const valorConfere =
    linha.provider === "STRIPE" &&
    sessao.amount_total === linha.amount_cents &&
    (sessao.currency ?? "").toLowerCase() === "brl";
  if (!sessaoConfere || !valorConfere) {
    await alertar(evento, "sessao_diverge_da_linha", {
      shopId: linha.shop_id,
      pagamento: linha.id,
      detalhe: {
        sessao: sessao.id,
        sessaoDaLinha: linha.provider_checkout_session_id,
        valorSessao: sessao.amount_total,
        valorLinha: linha.amount_cents,
        moeda: sessao.currency,
        provedor: linha.provider,
      },
    });
    return true;
  }
  const sessaoNaLinha = linha.provider_checkout_session_id
    ? {}
    : { provider_checkout_session_id: sessao.id };

  /* ------------------------------ expirada ------------------------------- */
  if (evento.type === "checkout.session.expired") {
    if (linha.status !== "PENDING") return true; // já fechada por outro caminho
    await transicionar(linha, { status: "EXPIRED", ...sessaoNaLinha }, "expirada");
    return true;
  }

  /* ------------------- conferência do PaymentIntent ---------------------- */
  const piId = idDe(sessao.payment_intent as string | Stripe.PaymentIntent | null);
  if (!piId) {
    await alertar(evento, "sessao_sem_payment_intent", {
      shopId: linha.shop_id,
      pagamento: linha.id,
      detalhe: { sessao: sessao.id },
    });
    return true;
  }
  const pi = await stripe().paymentIntents.retrieve(piId, { expand: ["latest_charge"] });
  const destino = idDe(pi.transfer_data?.destination as string | Stripe.Account | null);
  const piConfere =
    pi.amount === linha.amount_cents &&
    pi.currency.toLowerCase() === "brl" &&
    pi.metadata?.brizu_pagamento === linha.id &&
    !!linha.stripe_destination_account &&
    destino === linha.stripe_destination_account &&
    idDe(pi.on_behalf_of as string | Stripe.Account | null) === linha.stripe_destination_account;
  if (!piConfere) {
    await alertar(evento, "payment_intent_diverge_da_linha", {
      shopId: linha.shop_id,
      pagamento: linha.id,
      detalhe: {
        sessao: sessao.id,
        paymentIntent: pi.id,
        valorPi: pi.amount,
        valorLinha: linha.amount_cents,
        destinoPi: destino,
        destinoLinha: linha.stripe_destination_account,
      },
    });
    return true;
  }
  // Enquanto não pago, sem informação da Stripe fica o meio já gravado.
  const meio = meioInformado(pi) ?? linha.method;

  /* ------------------------------- falhou -------------------------------- */
  if (evento.type === "checkout.session.async_payment_failed") {
    if (linha.status !== "PROCESSING" && linha.status !== "PENDING") return true;
    await transicionar(
      linha,
      {
        status: "FAILED",
        provider_payment_id: pi.id,
        method: meio,
        failure_reason: pi.last_payment_error?.code ?? "async_payment_failed",
        ...sessaoNaLinha,
      },
      "falhou",
    );
    return true;
  }

  /* ---------------------- concluída sem pagamento ------------------------ */
  // checkout.session.completed com Pix ainda pendente: só PROCESSING
  if (evento.type === "checkout.session.completed" && sessao.payment_status !== "paid") {
    if (linha.status !== "PENDING") return true;
    await transicionar(
      linha,
      { status: "PROCESSING", provider_payment_id: pi.id, method: meio, ...sessaoNaLinha },
      "processando",
    );
    return true;
  }

  /* -------------------------------- paga --------------------------------- */
  // completed com payment_status=paid, ou async_payment_succeeded
  if (pi.status !== "succeeded") {
    // a sessão diz pago mas o PaymentIntent ainda não: a Stripe reenvia depois
    throw new Error(`COBRANCA_PI_NAO_CONFIRMADO:${pi.id}:${pi.status}`);
  }
  if (!(PAGAVEIS as readonly string[]).includes(linha.status)) {
    // PAID (repetição) ou já estornado/contestado: nunca regride
    if (
      linha.status === "PAID" &&
      !(await guardarEmailDoPagador(linha.id, sessao.customer_details?.email))
    )
      throw new Error("COBRANCA_EMAIL_DO_PAGADOR:" + linha.id);
    return true;
  }
  if (PAGO_COM_ALERTA.has(linha.status)) {
    // alerta ANTES da gravação: se ela falhar, a reentrega ainda vê o status antigo
    await alertar(evento, `pago_em_linha_${linha.status.toLowerCase()}`, {
      shopId: linha.shop_id,
      pagamento: linha.id,
      detalhe: { sessao: sessao.id, paymentIntent: pi.id, statusAnterior: linha.status },
    });
  }
  /*
   * Fechar em PAID exige o meio REAL dito pela Stripe: a linha nasce com um
   * palpite (CARD quando o cartão está habilitado) e um relatório financeiro
   * não pode herdá-lo. Sem o meio, a Stripe reenvia o evento.
   */
  const meioPago = meioInformado(pi);
  if (!meioPago) throw new Error("COBRANCA_MEIO_DESCONHECIDO:" + pi.id);
  const charge = pi.latest_charge && typeof pi.latest_charge !== "string" ? pi.latest_charge : null;
  // o e-mail que a pessoa digitou ao pagar, para o comprovante: antes de fechar o pagamento
  const emailGuardado = await guardarEmailDoPagador(linha.id, sessao.customer_details?.email);
  await transicionar(
    linha,
    {
      status: "PAID",
      paid_at: new Date(
        ((charge?.created ?? pi.created) || Date.now() / 1000) * 1000,
      ).toISOString(),
      provider_payment_id: pi.id,
      provider_charge_id: charge?.id ?? idDe(pi.latest_charge as string | null),
      method: meioPago,
      failure_reason: null,
      ...sessaoNaLinha,
    },
    "paga",
  );
  // o pagamento já está fechado; o erro só pede a reentrega para guardar o e-mail
  if (!emailGuardado) throw new Error("COBRANCA_EMAIL_DO_PAGADOR:" + linha.id);
  return true;
}

/* ------------------------- estornos (B11.5) ----------------------------- */

const EVENTOS_ESTORNO = [
  "refund.created",
  "refund.updated",
  "refund.failed",
  "charge.refund.updated",
  "charge.refunded",
] as const;

/**
 * Concilia os estornos Stripe da cobrança do cliente final. O estado vem SEMPRE
 * da consulta atual à Stripe (eventos chegam fora de ordem); a aplicação é a RPC
 * brizu_aplicar_estorno, idempotente e sem regressão. Estorno de cobrança do
 * Brizu criado fora dele (sem metadata.brizu_estorno, ex.: painel da Stripe)
 * vira alerta de conciliação. Devolve `false` se nenhum estorno é do Brizu.
 */
export async function tratarEventoEstorno(
  evento: Stripe.Event,
  stripe: () => StripeDoWebhook,
): Promise<boolean> {
  if (!(EVENTOS_ESTORNO as readonly string[]).includes(evento.type)) return false;
  if (evento.account) return false; // evento de subconta: o estorno de destino é da plataforma

  const ids: string[] = [];
  if (evento.type === "charge.refunded") {
    const charge = evento.data.object as Stripe.Charge;
    for await (const r of stripe().refunds.list({ charge: charge.id, limit: 100 })) ids.push(r.id);
  } else {
    ids.push((evento.data.object as Stripe.Refund).id);
  }

  let doBrizu = false;
  for (const id of ids) {
    const refund = await stripe().refunds.retrieve(id);
    const reservaId = refund.metadata?.brizu_estorno;
    const piId = idDe(refund.payment_intent as string | Stripe.PaymentIntent | null);

    if (!reservaId) {
      // não veio do Brizu: só interessa se for de uma cobrança de cliente final
      if (!piId) continue;
      const { data, error } = await supabaseAdmin
        .from("customer_payments")
        .select("id, shop_id")
        .eq("provider_payment_id", piId)
        .maybeSingle();
      if (error) throw new Error(`COBRANCA_LEITURA_FALHOU:${error.message}`);
      const pag = data as { id: string; shop_id: string } | null;
      if (!pag) continue;
      doBrizu = true;
      await alertar(evento, "estorno_fora_do_brizu", {
        item: refund.id,
        shopId: pag.shop_id,
        pagamento: pag.id,
        detalhe: { estorno: refund.id, valor: refund.amount, status: refund.status },
      });
      continue;
    }

    doBrizu = true;
    if (!UUID.test(reservaId)) {
      // metadata fora do formato (estorno criado à mão com o campo errado): o
      // banco recusaria e a Stripe reenviaria para sempre; alerta e segue
      await alertar(evento, "estorno_reserva_invalida", {
        item: refund.id,
        pagamento: refund.metadata?.brizu_pagamento ?? null,
        detalhe: { estorno: refund.id, reserva: reservaId },
      });
      continue;
    }
    const { aplicarEstadoDoEstorno } = await import("@/lib/financeiro/payments.server");
    try {
      await aplicarEstadoDoEstorno(reservaId, {
        stripeRefundId: refund.id,
        status: refund.status ?? "pending",
        amountCents: refund.amount,
        motivo: refund.failure_reason ?? null,
        // a RPC confere que é o PaymentIntent do pagamento da reserva
        paymentIntent: piId,
      });
    } catch (e) {
      const msg = (e as Error).message ?? "";
      const regra = [
        "REFUND_NOT_FOUND",
        "REFUND_STRIPE_ID_MISMATCH",
        "REFUND_AMOUNT_MISMATCH",
        "REFUND_PAYMENT_INTENT_MISMATCH",
        "REFUND_OVER_BALANCE",
      ].find((c) => msg.includes(c));
      // divergência de regra não se resolve reenviando: alerta e segue
      if (!regra) throw e;
      await alertar(evento, `estorno_${regra.toLowerCase()}`, {
        item: refund.id,
        pagamento: refund.metadata?.brizu_pagamento ?? null,
        detalhe: { estorno: refund.id, reserva: reservaId, valor: refund.amount },
      });
    }
  }
  return doBrizu;
}
