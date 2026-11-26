/**
 * Quest — Billing server-side (§15 Stripe + §16 Woovi/PIX).
 *
 * - Nenhum price_id/product_id/API key trafega para o frontend: o planCode é
 *   resolvido no servidor em lookup_key do Stripe.
 * - Status de assinatura só muda via webhook assinado (§15), nunca pelo
 *   retorno do browser.
 * - PIX: correlationID único (idempotência real), charge persistida em
 *   pix_charges, reconciliação via webhook Woovi autenticado.
 */
import Stripe from "stripe";
import { logger } from "@/lib/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { PLANS, type PlanTier } from "@/lib/plans";
import { priceFor } from "@/data/stripe-catalog";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do
// Supabase. Client sem tipagem para as tabelas novas — o contrato de
// colunas é garantido pela migration + rehearsal.

import type {
  BillingPlanOption,
  BillingSubscriptionSummary,
  PaymentStatus,
  PixChargeSummary,
} from "@/lib/contracts/billing.contract";

/* --------------------------------- plans -------------------------------- */

const PLAN_TIERS: PlanTier[] = ["starter", "pro", "premium", "enterprise"];

export function parsePlanCode(planCode: string): {
  tier: PlanTier;
  cycle: "monthly" | "sixMonth" | "yearly";
} {
  const m = /^(starter|pro|premium|enterprise)_(monthly|sixMonth|yearly)$/.exec(planCode);
  if (!m) throw new Error("INVALID_PLAN_CODE");
  return { tier: m[1] as PlanTier, cycle: m[2] as "monthly" | "sixMonth" | "yearly" };
}

export function listPlans(): BillingPlanOption[] {
  const options: BillingPlanOption[] = [];
  for (const tier of PLAN_TIERS) {
    const plan = PLANS[tier];
    if (!plan) continue;
    options.push({
      planCode: `${tier}_monthly`,
      name: `${plan.name} (mensal)`,
      amountCents: Math.round(plan.monthlyAmount * 100),
      interval: "month",
      methods: ["CARD_SUBSCRIPTION", "PIX"],
    });
    options.push({
      planCode: `${tier}_yearly`,
      name: `${plan.name} (anual)`,
      // valor do catálogo (antes: calculado por desconto arredondado); Pix
      // liberado também no anual (decisão do dono, 2026-11-25)
      amountCents: priceFor(tier, "annual").amountCents,
      interval: "year",
      methods: ["CARD_SUBSCRIPTION", "PIX"],
    });
    options.push({
      planCode: `${tier}_sixMonth`,
      name: `${plan.name} (semestral)`,
      amountCents: Math.round(priceFor(tier, "sixMonth").amountCents),
      interval: "sixMonth",
      methods: ["CARD_SUBSCRIPTION", "PIX"],
    });
  }
  return options;
}

/* ------------------------------- Stripe --------------------------------- */

function stripeConfig() {
  const env =
    (process.env["STRIPE_ENV"] as "sandbox" | "live" | undefined) ??
    (process.env["STRIPE_LIVE_API_KEY"] ? "live" : "sandbox");
  return { env };
}

const STRIPE_STATUS_MAP: Record<string, PaymentStatus> = {
  active: "paid",
  trialing: "pending",
  past_due: "past_due",
  unpaid: "past_due",
  paused: "pending",
  canceled: "cancelled",
  incomplete: "pending",
  incomplete_expired: "failed",
};

export async function getSubscriptionSummary(shopId: string): Promise<BillingSubscriptionSummary> {
  const empty: BillingSubscriptionSummary = {
    shopId,
    method: null,
    status: null,
    planCode: null,
    currentPeriodEnd: null,
    gateway: null,
  };

  const { data: sub } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("status, price_id, current_period_end")
    .eq("shop_id", shopId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (sub) {
    // price_id aqui é lookup_key (ex.: pro_monthly) — vira planCode direto.
    return {
      shopId,
      method: "CARD_SUBSCRIPTION",
      status: STRIPE_STATUS_MAP[sub.status] ?? "pending",
      planCode: sub.price_id,
      currentPeriodEnd: sub.current_period_end,
      gateway: "STRIPE",
    };
  }

  // Fallback: assinatura via PIX (última cobrança paga).
  const { data: pix } = await supabaseAdmin
    .from("pix_charges")
    .select("plan_code, paid_at")
    .eq("shop_id", shopId)
    .eq("status", "paid")
    .order("paid_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (pix) {
    const row = pix as { plan_code: string; paid_at: string | null };
    return {
      shopId,
      method: "PIX",
      status: "paid",
      planCode: row.plan_code,
      currentPeriodEnd: null,
      gateway: "WOOVI",
    };
  }
  return empty;
}

export async function createStripeCheckout(
  shopId: string,
  planCode: string,
  userId: string,
): Promise<{ checkoutUrl: string }> {
  const { tier, cycle } = parsePlanCode(planCode);
  // um meio por vez: com o checkout no Woovi, a Stripe não cobra
  const { gatewayDoCheckout } = await import("@/lib/billing/checkout-gateway");
  if (gatewayDoCheckout() !== "stripe") throw new Error("GATEWAY_INATIVO");
  // Pix em dia: o cartão não mudaria o plano até o Pix acabar — não cobra
  const { pixEmDiaAte } = await import("@/lib/billing/subscription-state.server");
  if (await lojaTemPixPagavel(shopId)) throw new Error("CHECKOUT_AGUARDANDO_PAGAMENTO");
  if (await pixEmDiaAte(shopId)) throw new Error("PIX_EM_DIA");
  const { assinaturaStripeEmVigor } = await import("@/lib/billing/subscription-state.server");
  if (await assinaturaStripeEmVigor(shopId, stripeConfig().env)) {
    throw new Error("CHECKOUT_JA_ASSINADO");
  }
  const { createStripeClient } = await import("@/lib/stripe.server");
  const { env } = stripeConfig();

  const { falhaAntesDaSessao, cicloDoCatalogo: cicloCat } =
    await import("@/lib/billing/pix-automatico");
  // preço SEMPRE pelo catálogo (o mesmo da tela): a intenção e a chave da Stripe
  // dependem do price_id — lookup_key poderia apontar outro objeto de preço
  const { ALLOWED_PRICE_IDS } = await import("@/data/stripe-catalog");
  const precoCatalogo = priceFor(tier, cicloCat(cycle)).priceId;
  if (!ALLOWED_PRICE_IDS.has(precoCatalogo)) throw new Error("PRICE_NOT_FOUND");
  let stripe: Stripe;
  let price: Stripe.Price | undefined;
  try {
    stripe = createStripeClient(env);
    price = await stripe.prices.retrieve(precoCatalogo);
  } catch (e) {
    // mesma classificação da tela: indisponível x tentar de novo x erro real
    if ((e as { code?: string })?.code === "resource_missing") throw new Error("PRICE_NOT_FOUND");
    const falha = falhaAntesDaSessao(e);
    if (falha === "indisponivel") throw new Error("STRIPE_NOT_CONFIGURED");
    if (falha === "tentar_de_novo") throw new Error("CHECKOUT_TENTAR_DE_NOVO");
    throw e;
  }
  if (!price || price.active !== true || price.id !== precoCatalogo) {
    throw new Error("PRICE_NOT_FOUND");
  }

  const siteOrigin = process.env["SITE_ORIGIN"] ?? "https://brizu.com.br";
  const { opcoesCartaoEPix, cicloDoCatalogo, nomeDoPlano } =
    await import("@/lib/billing/pix-automatico");
  const { criarSessaoCartaoEPix } = await import("@/lib/billing/pix-automatico.server");
  // ciclo mapeado um a um (desconhecido = erro) e valor conferido contra o
  // catálogo antes de montar o teto do Pix
  const ciclo = cicloDoCatalogo(cycle);
  const esperado = priceFor(tier, ciclo).amountCents;
  if (price.currency?.toLowerCase() !== "brl" || price.unit_amount !== esperado) {
    throw new Error("PRICE_MISMATCH");
  }
  const resultado = await criarSessaoCartaoEPix(
    stripe,
    {
      mode: "subscription",
      line_items: [{ price: price.id, quantity: 1 }],
      success_url: `${siteOrigin}/app/pagamento/sucesso`,
      cancel_url: `${siteOrigin}/app/pagamento/falha`,
      client_reference_id: userId,
      // ciclo gravado igual nos dois caminhos (vocabulário do catálogo)
      subscription_data: {
        metadata: { userId, shop_id: shopId, plan: tier, cycle: ciclo, price_id: price.id },
      },
      metadata: { userId, shop_id: shopId, plan: tier, cycle: ciclo, price_id: price.id },
    },
    opcoesCartaoEPix(ciclo, esperado, nomeDoPlano(tier)),
    { caminho: "api", loja: shopId, usuario: userId, preco: price.id, ambiente: env },
  );
  if (resultado.tipo === "ambigua") throw new Error("CHECKOUT_RESPOSTA_PERDIDA");
  if (resultado.tipo === "tentar_de_novo") throw new Error("CHECKOUT_TENTAR_DE_NOVO");
  if (resultado.tipo === "ja_assinado") throw new Error("CHECKOUT_JA_ASSINADO");
  if (resultado.tipo === "indisponivel") throw new Error("STRIPE_NOT_CONFIGURED");
  if (resultado.tipo === "aguardando_pagamento") throw new Error("CHECKOUT_AGUARDANDO_PAGAMENTO");
  return { checkoutUrl: resultado.url };
}

export async function openStripePortal(shopId: string): Promise<{ portalUrl: string }> {
  const { createStripeClient } = await import("@/lib/stripe.server");
  const { env } = stripeConfig();

  let stripe: Stripe;
  try {
    stripe = createStripeClient(env);
  } catch {
    throw new Error("STRIPE_NOT_CONFIGURED");
  }

  let customerId: string | null = null;
  const { data: sub } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("stripe_customer_id")
    .eq("shop_id", shopId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  customerId = sub?.stripe_customer_id ?? null;

  if (!customerId) {
    const { data: shop } = await supabaseAdmin
      .from("shops")
      .select("name")
      .eq("id", shopId)
      .maybeSingle();
    if (!customerId) {
      const customer = await stripe.customers.create({
        metadata: { shop_id: shopId },
        name: (shop?.name as string | undefined) ?? undefined,
      });
      customerId = customer.id;
      // Persistência do customer: tabela stripe_subscriptions (a única com a coluna).
      const { error: custErr } = await supabaseAdmin
        .from("stripe_subscriptions")
        .update({ stripe_customer_id: customerId })
        .eq("shop_id", shopId);
      // O customer JÁ existe na Stripe. Sem gravar o id, a próxima chamada cria
      // OUTRO para a mesma loja, e o histórico de cobrança se parte em dois
      // clientes distintos no painel.
      if (custErr) {
        logger.error("[billing] stripe customer criado mas id não persistido", custErr, {
          shopId,
          customerId,
        });
      }
    }
  }

  const siteOrigin = process.env["SITE_ORIGIN"] ?? "https://brizu.com.br";
  const portal = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${siteOrigin}/app/configuracoes`,
  });
  return { portalUrl: portal.url };
}

/* ----------------------------- Woovi / PIX ------------------------------ */

function wooviConfig(): { appId: string } {
  const appId = process.env.WOOVI_APP_ID?.trim();
  if (!appId) throw new Error("WOOVI_NOT_CONFIGURED");
  return { appId };
}

interface WooviChargeResponse {
  charge?: {
    correlationID?: string;
    globalID?: string;
    id?: string;
    qrCodeImage?: string;
    brCode?: string;
    status?: string;
    expiresIn?: number;
    expiresDate?: string;
    paidAt?: string;
  };
  errors?: Array<{ message?: string }>;
}

/**
 * Vencimento do QR segundo a Woovi: expiresDate (data absoluta) é a fonte
 * primária; expiresIn (segundos) só na falta dela. Sem nenhum dos dois, vale 1 h
 * localmente — passado isso, o QR só é reapresentado depois de a Woovi
 * confirmar que ainda vale (pixPendenteDaLoja consulta quando "parece vencido").
 */
function vencimentoDaCobranca(charge: { expiresDate?: string; expiresIn?: number }): number {
  const data = charge.expiresDate ? Date.parse(charge.expiresDate) : NaN;
  if (Number.isFinite(data)) return data;
  if (charge.expiresIn && charge.expiresIn > 0) return Date.now() + charge.expiresIn * 1000;
  return Date.now() + 60 * 60 * 1000;
}

function mapWooviStatus(status: string | undefined): PaymentStatus {
  switch ((status ?? "").toUpperCase()) {
    case "COMPLETED":
      return "paid";
    case "ACTIVE":
      return "pending";
    case "EXPIRED":
      return "cancelled";
    case "FAILED":
      return "failed";
    case "REFUNDED":
      return "refunded";
    default:
      return "pending";
  }
}

export async function createPixCharge(
  shopId: string,
  planCode: string,
  idempotencyKey: string,
): Promise<PixChargeSummary> {
  // um meio por vez: com a Stripe ativa (padrão), a Woovi não cobra — vale para
  // a tela e para a API, porque a trava fica aqui, no ponto compartilhado
  const { gatewayDoCheckout } = await import("@/lib/billing/checkout-gateway");
  if (gatewayDoCheckout() !== "woovi") throw new Error("GATEWAY_INATIVO");
  const plan = listPlans().find((p) => p.planCode === planCode);
  if (!plan || !plan.methods.includes("PIX")) throw new Error("INVALID_PLAN_CODE");
  const { appId } = wooviConfig();
  // algo da Stripe ainda pode cobrar (assinatura, sessão recente): não gera Pix
  const { stripePodeCobrar } = await import("@/lib/billing/subscription-state.server");
  if (await stripePodeCobrar(shopId, stripeConfig().env)) throw new Error("OUTRO_MEIO_PENDENTE");
  // QR substituído (cancelado só no banco) ainda não invalidado na Woovi: pode
  // ser pago — nenhum QR novo até a Woovi confirmar que ele não vale mais
  if ((await invalidarQrsSubstituidos(shopId)) > 0) throw new Error("PIX_STATUS_UNAVAILABLE");
  // um Pix pendente por loja: o mesmo plano (e valor) reaproveita o QR
  const reaproveitar = (p: PixPendente | null) => {
    if (!p) return null;
    if (p.plan_code === planCode && p.amount_cents === plan.amountCents && p.br_code) {
      return toPixSummary(p);
    }
    throw new Error("PIX_PENDENTE");
  };
  // Pix pago cujo plano ainda não foi ativado: não emite outro — só retoma
  if (await retomarPixPagoSemAtivacao(shopId)) throw new Error("PIX_JA_PAGO");
  // depois da retomada: ela pode ter acabado de ativar o plano desta loja
  // plano pago por Pix ainda vale: só renova nos últimos dias (o vencimento novo
  // soma ao atual na ativação, então antecipar não perde dias já pagos)
  const { pixEmDiaAte } = await import("@/lib/billing/subscription-state.server");
  const emDiaAte = await pixEmDiaAte(shopId);
  if (
    emDiaAte &&
    (emDiaAte === "sem_prazo" || Date.parse(emDiaAte) - Date.now() > JANELA_RENOVACAO_MS)
  ) {
    throw new Error("PIX_EM_DIA");
  }
  const ja = reaproveitar(await pixPendenteDaLoja(shopId));
  if (ja) return ja;
  // reserva atômica do meio ANTES de falar com a Woovi: barra a Stripe e outro
  // Pix simultâneo. Vale um dia de saída (cobre resposta perdida); o dono é o
  // próprio registro do Pix, para a reconciliação poder liberar depois.
  const { reservarMeio, liberarMeio } = await import("@/lib/billing/subscription-state.server");
  const pixId = crypto.randomUUID();
  // reserva curta de saída (o registro pendente, mesmo sem QR, já bloqueia a
  // Stripe); estendida até o QR vencer só depois de gravado
  if (!(await reservarMeio(shopId, "woovi", pixId, new Date(Date.now() + RESERVA_INICIAL_MS)))) {
    throw new Error("OUTRO_MEIO_PENDENTE");
  }
  // outro Pix pode ter sido gravado entre a leitura e a reserva: a nossa
  // reserva (dono sem registro) é desfeita antes de devolver ou recusar
  let gravadoAgora: PixChargeSummary | null;
  try {
    gravadoAgora = reaproveitar(await pixPendenteDaLoja(shopId));
  } catch (e) {
    await liberarMeio(shopId, pixId);
    throw e;
  }
  if (gravadoAgora) {
    await liberarMeio(shopId, pixId);
    return gravadoAgora;
  }

  // 1) o registro vem ANTES da cobrança: se a resposta da Woovi se perder, a
  // linha pendente (sem QR) bloqueia novas cobranças e a reconciliação
  // pergunta à Woovi por este correlationID — nada fica cobrado sem registro
  // único por tentativa: a barreira contra duplicidade é o "um Pix pendente por
  // loja" (índice + reserva), não a chave do cliente
  void idempotencyKey;
  const correlationID = `dz23-${shopId}-${pixId}`.slice(0, 200);
  const { error: erroReg } = await supabaseAdmin.from("pix_charges").insert({
    id: pixId,
    shop_id: shopId,
    plan_code: planCode,
    amount_cents: plan.amountCents,
    correlation_id: correlationID,
    status: "pending",
    expires_at: new Date(Date.now() + DIA_MS).toISOString(),
  });
  if (erroReg?.code === "23505") {
    await liberarMeio(shopId, pixId);
    const vencedor = reaproveitar(await pixPendenteDaLoja(shopId));
    if (vencedor) return vencedor;
    throw new Error("PIX_PENDENTE");
  }
  if (erroReg) {
    await liberarMeio(shopId, pixId);
    throw new Error("PIX_PERSIST_FAILED");
  }

  // 2) cobra na Woovi
  let res: Response;
  try {
    res = await fetch("https://api.woovi.com/api/v1/charge", {
      method: "POST",
      headers: { Authorization: appId, "Content-Type": "application/json" },
      body: JSON.stringify({ correlationID, value: plan.amountCents }),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    // resposta perdida: a cobrança PODE existir — fica pendente para conferir
    throw new Error("WOOVI_CHARGE_INCERTO");
  }
  const data = (await res.json().catch(() => null)) as WooviChargeResponse | null;
  // recusa DEFINITIVA só nos códigos que não deixam a cobrança criada (pedido
  // inválido, credencial recusada); qualquer outro 4xx (404, 409, 408, 425, 429…)
  // pode ter criado a cobrança: fica pendente e a reconciliação confere
  const recusaDefinitiva = [400, 401, 403, 422].includes(res.status);
  if (res.status >= 400 && res.status < 500 && !recusaDefinitiva) {
    logger.error("[quest.billing] woovi respondeu conflito na criação", { shopId });
    throw new Error("WOOVI_CHARGE_INCERTO");
  }
  if (recusaDefinitiva) {
    // recusa explícita: nada foi emitido — encerra o registro e libera o meio
    logger.error("[quest.billing] woovi recusou a cobrança", { shopId, status: res.status });
    await encerrarRegistro(pixId);
    await liberarMeio(shopId, pixId);
    throw new Error("WOOVI_CHARGE_FAILED");
  }
  if (!res.ok || !data?.charge?.brCode) {
    logger.error("[quest.billing] woovi charge incerta", { shopId, status: res.status });
    throw new Error("WOOVI_CHARGE_INCERTO");
  }
  const charge = data.charge;
  const vence = vencimentoDaCobranca(charge);
  // 3) completa o registro com o QR e estende a reserva até o QR vencer
  const { data: row, error } = await supabaseAdmin
    .from("pix_charges")
    .update({
      gateway_charge_id: charge.globalID ?? charge.correlationID ?? charge.id ?? correlationID,
      // sempre pendente aqui: qualquer outro estado (pago, vencido) passa pelo
      // caminho do webhook/conferência, que registra a data e ativa o plano
      status: "pending",
      br_code: charge.brCode ?? null,
      qr_code_image: charge.qrCodeImage ?? null,
      expires_at: new Date(vence).toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", pixId)
    // um webhook rápido pode já ter avançado o status: nunca volta para trás
    .eq("status", "pending")
    .select("id, status, amount_cents, br_code, qr_code_image, expires_at, gateway_charge_id")
    .single();
  // falha ao completar: a linha pendente segue bloqueando e a reconciliação
  // busca o QR pela Woovi na próxima tentativa
  if (error || !row) throw new Error("WOOVI_CHARGE_INCERTO");
  // estende a reserva até o QR vencer — melhor esforço: o Pix já está gravado e
  // pendente, e a linha pendente por si só bloqueia a Stripe (lojaTemPixPagavel)
  try {
    const estendeu = await reservarMeio(
      shopId,
      "woovi",
      pixId,
      new Date(Math.max(vence, Date.now()) + FOLGA_PIX_MS),
    );
    if (!estendeu) logger.error("[quest.billing] não estendeu a reserva do Pix", { shopId });
  } catch {
    logger.error("[quest.billing] falha ao estender a reserva do Pix", { shopId });
  }
  return toPixSummary(row as PixChargeRow);
}

/**
 * Pix pago cuja ativação do plano ainda não foi confirmada (ativado_em vazio):
 * tenta ativar de novo e devolve true enquanto a ativação não estiver gravada.
 * Enquanto for true, nenhum dos dois meios emite nova cobrança.
 */
async function retomarPixPagoSemAtivacao(shopId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("pix_charges")
    .select("id, shop_id, plan_code, paid_at" as never)
    .eq("shop_id", shopId)
    .eq("status", "paid")
    .is("ativado_em" as never, null)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
  const c = data as unknown as {
    id: string;
    shop_id: string;
    plan_code: string;
    paid_at: string | null;
  } | null;
  if (!c) return false;
  try {
    await ativarPixPago(c);
    // ativou: o plano já reflete o pagamento ("Pix em dia" decide daqui em diante)
    return false;
  } catch {
    logger.error("[quest.billing] Pix pago ainda sem ativação; checkout segue bloqueado", {
      shopId,
    });
    return true;
  }
}

/** Marca como cancelado um registro de Pix que a Woovi não emitiu. */
async function encerrarRegistro(id: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("pix_charges")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "pending");
  if (error) logger.error("[quest.billing] falha ao encerrar registro de Pix", { id });
}

/**
 * QR codes substituídos (a migração 001400 cancelou pendências duplicadas, ou
 * outra cobrança da loja foi paga) são cancelados SÓ no banco: na Woovi ainda
 * podem ser pagos. Aqui eles são invalidados lá (DELETE da cobrança). Se a Woovi
 * recusar, confere o estado: pago → registra (o webhook aceita cancelado → pago);
 * vencido/inexistente → nada a fazer. Devolve quantos seguem SEM confirmação
 * (enquanto houver, a loja não emite outro QR nem abre a Stripe).
 */
/**
 * Invalida um QR substituído na Woovi. Consulta PRIMEIRO: se já foi pago,
 * registra o pagamento (cancelado → pago) em vez de apagar; se ainda vale, apaga;
 * vencido/estornado/inexistente (confirmado pelo correlationID) = resolvido.
 * true = não pode mais ser pago sem registro.
 */
async function invalidarUmQr(
  l: { gateway_charge_id: string | null; correlation_id: string | null },
  ref: string,
  appId: string,
  limite: number,
): Promise<boolean> {
  const url = (id: string) => `https://api.woovi.com/api/v1/charge/${encodeURIComponent(id)}`;
  const consultar = async (id: string) => {
    const res = await fetch(url(id), {
      headers: { Authorization: appId },
      signal: AbortSignal.timeout(tempoRestante(limite, 8000)),
    });
    if (res.status === 404) return { inexistente: true as const };
    if (!res.ok) return null;
    const charge = ((await res.json().catch(() => null)) as WooviChargeResponse | null)?.charge;
    return { inexistente: false as const, charge };
  };
  let estado = await consultar(ref);
  // o id gravado pode não ser o que a Woovi aceita: confirma pelo correlationID
  // id que a Woovi reconhece (o gravado pode não ser): é com ele que se apaga
  let idValido = ref;
  if (estado?.inexistente && l.correlation_id && l.correlation_id !== ref) {
    estado = await consultar(l.correlation_id);
    idValido = l.correlation_id;
  }
  if (!estado) return false;
  if (estado.inexistente) return true;
  const s = (estado.charge?.status ?? "").toUpperCase();
  if (s === "COMPLETED") {
    // pelo correlationID (sempre gravado por nós): o id da Woovi gravado pode
    // ser justamente o que ela não reconhece
    const r = await applyWooviWebhook(
      {
        correlationID: l.correlation_id ?? undefined,
        chargeID: l.correlation_id ? undefined : (l.gateway_charge_id ?? undefined),
        status: s,
        paidAt: estado.charge?.paidAt,
      },
      // já estamos invalidando: não dispara outra invalidação (sem recursão)
      { semInvalidar: true, limite },
    );
    // só está resolvido se a linha local foi achada (pagamento registrado)
    return r.reason !== "unknown_charge" && r.reason !== "missing_identifier";
  }
  if (s === "EXPIRED" || s === "FAILED" || s === "REFUNDED") return true;
  if (s !== "ACTIVE") return false;
  const del = await fetch(url(idValido), {
    method: "DELETE",
    headers: { Authorization: appId },
    signal: AbortSignal.timeout(tempoRestante(limite, 8000)),
  });
  return del.ok;
}

export async function invalidarQrsSubstituidos(shopId?: string): Promise<number> {
  let consulta = supabaseAdmin
    .from("pix_charges")
    .select("id, shop_id, correlation_id, gateway_charge_id, expires_at, created_at" as never)
    .eq("invalidar_na_woovi" as never, true as never);
  if (shopId) consulta = consulta.eq("shop_id", shopId);
  // no checkout de uma loja, lote curto (a requisição do cliente espera);
  // a varredura do servidor faz o grosso
  const LOTE = shopId ? 5 : 50;
  // as menos tentadas primeiro (quem falha vai para o fim)
  const { data, error } = await consulta.order("updated_at", { ascending: true }).limit(LOTE);
  if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
  const linhas = (data ?? []) as unknown as Array<{
    id: string;
    correlation_id: string | null;
    gateway_charge_id: string | null;
    expires_at: string | null;
    created_at: string | null;
  }>;
  if (!linhas.length) return 0;
  // sem a Woovi configurada não dá para apagar — mas o bloqueio tem prazo: o
  // QR só bloqueia enquanto ainda pode ser pago (ver jaNaoPagavel)
  let appId: string | null = null;
  try {
    appId = wooviConfig().appId;
  } catch {
    appId = null;
  }
  let restam = 0;
  // orçamento de tempo: no checkout a pessoa espera; na varredura, o cron.
  // O que não couber continua marcado (e bloqueando) para a próxima vez.
  const limite = Date.now() + (shopId ? 20_000 : 40_000);
  for (const [n, l] of linhas.entries()) {
    if (Date.now() + 2000 > limite) {
      restam += linhas.length - n;
      break;
    }
    // nosso correlationID primeiro: sempre gravado e aceito pela Woovi (o id
    // dela gravado pode não ser o que a consulta aceita)
    const ref = l.correlation_id ?? l.gateway_charge_id;
    // só a Woovi libera um QR substituído: sem a Woovi configurada ele segue
    // marcado (e bloqueando) — a liberação manual, depois de conferir no painel
    // da Woovi, é zerar invalidar_na_woovi da linha
    let resolvido = false;
    if (!resolvido && ref && appId) {
      try {
        resolvido = await invalidarUmQr(l, ref, appId, limite);
      } catch {
        resolvido = false;
      }
    }
    if (resolvido) {
      const { error: erroMarca } = await supabaseAdmin
        .from("pix_charges")
        .update({ invalidar_na_woovi: false } as never)
        .eq("id", l.id);
      if (erroMarca) resolvido = false;
    }
    if (!resolvido) {
      restam++;
      logger.error("[quest.billing] QR substituído ainda não invalidado na Woovi", { id: l.id });
      // vai para o fim da fila (só ordenação: falhar aqui não muda a decisão)
      try {
        const { error: erroFila } = await supabaseAdmin
          .from("pix_charges")
          .update({ updated_at: new Date().toISOString() })
          .eq("id", l.id);
        if (erroFila) throw erroFila;
      } catch {
        logger.error("[quest.billing] falha ao reordenar QR substituído", { id: l.id });
      }
    }
  }
  // zero só vale se não restar NENHUMA linha marcada — inclusive as que esta
  // própria passada marcou (pagamento de um QR antigo cancela o atual)
  if (restam === 0) {
    let sobra = supabaseAdmin
      .from("pix_charges")
      .select("id")
      .eq("invalidar_na_woovi" as never, true as never);
    if (shopId) sobra = sobra.eq("shop_id", shopId);
    const { data: resto, error: erroResto } = await sobra.limit(1);
    if (erroResto) throw new Error("PIX_STATUS_UNAVAILABLE");
    if ((resto ?? []).length > 0) return 1;
  }
  return restam;
}

/** Folga além do vencimento do Pix (relógio da Woovi x nosso). */
const FOLGA_PIX_MS = 10 * 60 * 1000;
const DIA_MS = 24 * 60 * 60 * 1000;
type PixPendente = PixChargeRow & { plan_code: string };

/**
 * Pix pendente da loja que ainda pode ser pago. Nunca é encerrado pelo nosso
 * relógio: se parece vencido (ou não tem vencimento e já passou um dia), a
 * Woovi é consultada e só a resposta DELA muda o status (mesma transição do
 * webhook). Sem confirmação, a pendência continua bloqueando — melhor esperar
 * do que emitir um segundo instrumento enquanto o primeiro ainda é pagável.
 */
async function pixPendenteDaLoja(shopId: string): Promise<PixPendente | null> {
  const ler = async () => {
    const { data, error } = await supabaseAdmin
      .from("pix_charges")
      .select(
        "id, shop_id, status, amount_cents, br_code, qr_code_image, expires_at, gateway_charge_id, plan_code, correlation_id, created_at",
      )
      .eq("shop_id", shopId)
      .eq("status", "pending")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
    return data as PixRegistro | null;
  };
  const linha = await ler();
  if (!linha) return null;
  const semQr = !linha.br_code;
  if (semQr && criadoHaMenosDe(linha, EM_CRIACAO_MS)) throw new Error("PIX_EM_CRIACAO");
  if (!semQr && !pareceVencido(linha)) return linha;
  // sem QR (resposta perdida) ou aparentemente vencido: só a Woovi decide
  const estado = await confirmarPelaWoovi(linha);
  if (estado === "paid") throw new Error("PIX_JA_PAGO");
  const depois = await ler();
  if (depois && !depois.br_code) throw new Error("PIX_EM_CRIACAO");
  // a conferência pode ter gravado "pago" e a ativação falhado depois: a
  // linha sai de "pendente", mas o pagamento existe — nunca "sem pendência"
  if (!depois && (await retomarPixPagoSemAtivacao(shopId))) throw new Error("PIX_JA_PAGO");
  // a Woovi não confirmou (falha/sem resposta) e o QR parece vencido: não entrega
  // um QR possivelmente impagável — continua pendente (bloqueando) e indisponível
  if (depois && estado === null && pareceVencido(depois)) {
    throw new Error("PIX_STATUS_UNAVAILABLE");
  }
  return depois;
}

type PixRegistro = PixPendente & {
  shop_id?: string;
  correlation_id?: string;
  created_at?: string;
};

/** Registro recém-criado ainda pode estar falando com a Woovi. */
const EM_CRIACAO_MS = 60 * 1000;

function criadoHaMenosDe(l: { created_at?: string }, ms: number): boolean {
  return l.created_at ? Date.now() - Date.parse(l.created_at) < ms : false;
}

/** Vencido pelo nosso relógio (com folga) ou sem vencimento há mais de um dia. */
function pareceVencido(l: { expires_at: string | null; created_at?: string }): boolean {
  if (l.expires_at) return Date.parse(l.expires_at) + FOLGA_PIX_MS <= Date.now();
  return l.created_at ? Date.parse(l.created_at) + DIA_MS <= Date.now() : false;
}

/**
 * A Woovi diz que a cobrança não existe: encerra o registro e libera o meio.
 * Registro recente nascido de resposta incerta fica (a Woovi pode ainda não
 * enxergar a cobrança) — não encerra antes de 10 min. true = encerrou.
 */
async function cobrancaInexistente(
  l: {
    id: string;
    br_code?: string | null;
    shop_id?: string;
    created_at?: string;
    correlation_id?: string | null;
    gateway_charge_id?: string | null;
  },
  limite = Infinity,
): Promise<boolean> {
  // um 404 pode ser atraso de propagação na Woovi: nada é encerrado antes de
  // 1 h, com ou sem QR gravado (sem QR, o cliente nunca recebeu o código Pix:
  // a tela só mostra o QR depois de gravá-lo), e sempre confirmando também pelo
  // correlationID (o id gravado pode ser outro)
  if (criadoHaMenosDe(l, 60 * 60 * 1000)) return false;
  // o id gravado pode não ser o que a Woovi aceita: confirma SEMPRE pelo
  // correlationID (com ou sem QR gravado) e aplica o estado real se ela achar
  if (l.gateway_charge_id && l.correlation_id && l.gateway_charge_id !== l.correlation_id) {
    try {
      const res = await fetch(
        `https://api.woovi.com/api/v1/charge/${encodeURIComponent(l.correlation_id)}`,
        {
          headers: { Authorization: wooviConfig().appId },
          signal: AbortSignal.timeout(tempoRestante(limite, 8000)),
        },
      );
      if (res.status !== 404) {
        if (res.ok) {
          const charge = ((await res.json().catch(() => null)) as WooviChargeResponse | null)
            ?.charge;
          const st = (charge?.status ?? "").toUpperCase();
          if (st === "ACTIVE") await aplicarAtivoDaWoovi(l, charge, l.correlation_id);
          else if (["COMPLETED", "EXPIRED", "FAILED", "REFUNDED"].includes(st)) {
            await applyWooviWebhook({
              correlationID: l.correlation_id,
              status: st,
              paidAt: charge?.paidAt,
            });
          }
        }
        return false;
      }
    } catch {
      return false;
    }
  }
  if (l.br_code) {
    logger.error("[quest.billing] Woovi não conhece um Pix com QR: encerrado", { id: l.id });
  }
  await encerrarRegistro(l.id);
  if (l.shop_id) {
    const { liberarMeio } = await import("@/lib/billing/subscription-state.server");
    await liberarMeio(l.shop_id, l.id);
  }
  return true;
}

/**
 * A Woovi diz que o QR ainda vale (ACTIVE): grava o QR perdido, ou atualiza o
 * vencimento local pelo dela e estende a reserva do meio até lá. Usado pela
 * conferência do checkout E pela varredura (o vencimento local nunca fica para
 * trás do da Woovi enquanto o QR pode ser pago).
 */
/**
 * Tempo-limite de uma chamada à Woovi dentro de um orçamento: nunca passa do que
 * resta (mínimo de 1 s, para a chamada não ser abortada antes de sair).
 */
function tempoRestante(limite: number, maximo: number): number {
  return Math.max(1000, Math.min(maximo, limite - Date.now()));
}

/** Reserva do meio até o QR vencer (melhor esforço: a linha pendente já bloqueia). */
async function estenderReservaDoPix(
  l: { id: string; shop_id?: string },
  vence: number,
): Promise<void> {
  if (!l.shop_id || !Number.isFinite(vence) || vence <= Date.now()) return;
  try {
    const { reservarMeio } = await import("@/lib/billing/subscription-state.server");
    await reservarMeio(l.shop_id, "woovi", l.id, new Date(vence + FOLGA_PIX_MS));
  } catch {
    logger.error("[quest.billing] falha ao estender a reserva do Pix", { id: l.id });
  }
}

async function aplicarAtivoDaWoovi(
  l: { id: string; br_code?: string | null; shop_id?: string },
  charge: NonNullable<WooviChargeResponse["charge"]> | undefined,
  ref: string,
): Promise<void> {
  if (!l.br_code && charge?.brCode) {
    // a cobrança existe e ainda vale: grava o QR que se perdeu
    const { error: erroQr } = await supabaseAdmin
      .from("pix_charges")
      .update({
        gateway_charge_id: charge.globalID ?? charge.correlationID ?? charge.id ?? ref,
        br_code: charge.brCode,
        qr_code_image: charge.qrCodeImage ?? null,
        expires_at: new Date(vencimentoDaCobranca(charge)).toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", l.id)
      .eq("status", "pending");
    // sem gravar, a linha segue sem QR: continua bloqueando (em criação) e a
    // próxima tentativa consulta a Woovi de novo
    if (erroQr) logger.error("[quest.billing] falha ao gravar o QR recuperado", { id: l.id });
    await estenderReservaDoPix(l, vencimentoDaCobranca(charge));
    return;
  }
  if (l.br_code) {
    // ainda vale na Woovi: o vencimento local estava atrasado — usa o dela
    // (expiresDate; na falta, expiresIn). Sem vencimento novo (ou com data já
    // passada, contraditória com ACTIVE), vale por mais 1 h e é reconferido
    const vence = Math.max(vencimentoDaCobranca(charge ?? {}), Date.now() + 60 * 60 * 1000);
    if (Number.isFinite(vence) && vence > Date.now()) {
      const { error: erroVence } = await supabaseAdmin
        .from("pix_charges")
        .update({
          expires_at: new Date(vence).toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", l.id)
        .eq("status", "pending");
      if (erroVence)
        logger.error("[quest.billing] falha ao gravar o vencimento da Woovi", { id: l.id });
      await estenderReservaDoPix(l, vence);
    }
    return;
  }
}

/**
 * Pergunta à Woovi o estado real do Pix e aplica a transição do webhook.
 * - 404: a cobrança não existe no provedor → encerra o registro e libera o meio;
 * - ativa sem QR gravado (resposta perdida) → grava o QR;
 * - qualquer falha → mantém pendente (bloqueando), com alerta.
 * Devolve o status local resultante, ou null se nada mudou.
 */
async function confirmarPelaWoovi(l: PixRegistro): Promise<string | null> {
  // nosso correlationID primeiro (sempre gravado e aceito pela Woovi)
  const ref = l.correlation_id ?? l.gateway_charge_id;
  if (!ref) return null;
  try {
    const { appId } = wooviConfig();
    const res = await fetch(`https://api.woovi.com/api/v1/charge/${encodeURIComponent(ref)}`, {
      headers: { Authorization: appId },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 404) return (await cobrancaInexistente(l)) ? "cancelled" : null;
    if (!res.ok) {
      logger.error("[quest.billing] Woovi não confirmou um Pix pendente", { status: res.status });
      return null;
    }
    const data = (await res.json().catch(() => null)) as WooviChargeResponse | null;
    const charge = data?.charge;
    const status = charge?.status?.toUpperCase();
    if (!status || !["COMPLETED", "ACTIVE", "EXPIRED", "FAILED", "REFUNDED"].includes(status)) {
      return null;
    }
    if (status === "ACTIVE") {
      await aplicarAtivoDaWoovi(l, charge, ref);
      return "pending";
    }
    // o que vale é a resposta da Woovi: se a gravação local falhar, o webhook
    // ou a varredura de reconciliação aplicam depois — mas esta chamada já sabe
    // o estado real (ex.: pago) e não pode tratar a loja como "sem pendência"
    try {
      await applyWooviWebhook({
        correlationID: l.correlation_id ?? undefined,
        chargeID: l.correlation_id ? undefined : (l.gateway_charge_id ?? undefined),
        status,
        paidAt: charge?.paidAt,
      });
    } catch {
      // sem gravar, o estado local (plano, "Pix em dia") ainda não reflete o
      // pagamento: devolver "pago" liberaria a Stripe com o plano desatualizado.
      // Mantém pendente (os dois checkouts seguem bloqueados) até o webhook ou a
      // reconciliação aplicarem
      logger.error("[quest.billing] Woovi confirmou o Pix mas a gravação local falhou");
      return null;
    }
    return mapWooviStatus(status);
  } catch {
    logger.error("[quest.billing] não confirmou na Woovi um Pix pendente");
    return null;
  }
}

/**
 * Usada pelo checkout da Stripe: a loja tem Pix (Woovi) que ainda pode ser
 * pago (ou que está sendo criado)? Pendências duvidosas são confirmadas na Woovi.
 */
export async function lojaTemPixPagavel(shopId: string): Promise<boolean> {
  // QR antigo ainda não invalidado na Woovi: pode ser pago — Stripe fechada
  if ((await invalidarQrsSubstituidos(shopId)) > 0) return true;
  // pago mas o plano ainda não refletiu: bloqueia até a ativação confirmar
  if (await retomarPixPagoSemAtivacao(shopId)) return true;
  try {
    return (await pixPendenteDaLoja(shopId)) !== null;
  } catch (e) {
    const msg = (e as Error).message;
    // pago: se a ativação já está gravada, quem decide é o "Pix em dia";
    // se ainda não, segue bloqueando
    if (msg === "PIX_JA_PAGO") return retomarPixPagoSemAtivacao(shopId);
    if (msg === "PIX_EM_CRIACAO") return true;
    throw e;
  }
}

interface PixChargeRow {
  id: string;
  status: string;
  amount_cents: number;
  br_code: string | null;
  qr_code_image: string | null;
  expires_at: string | null;
  gateway_charge_id: string | null;
}

function toPixSummary(row: PixChargeRow): PixChargeSummary {
  return {
    chargeId: row.id,
    status: row.status as PaymentStatus,
    amountCents: row.amount_cents,
    brCode: row.br_code,
    qrCodeImage: row.qr_code_image,
    expiresAt: row.expires_at,
  };
}

export async function getPixChargeWithTenant(
  chargeId: string,
): Promise<(PixChargeSummary & { shopId: string }) | null> {
  const isUuid = /^[0-9a-f-]{36}$/i.test(chargeId);
  const query = supabaseAdmin
    .from("pix_charges")
    .select(
      "id, shop_id, status, amount_cents, br_code, qr_code_image, expires_at, gateway_charge_id",
    );
  const { data } = await (
    isUuid ? query.eq("id", chargeId) : query.eq("gateway_charge_id", chargeId)
  ).maybeSingle();
  if (!data) return null;
  const row = data as PixChargeRow & { shop_id: string };
  return { ...toPixSummary(row), shopId: row.shop_id };
}

/**
 * Data econômica do pagamento: a que a Woovi informa (paidAt). Webhook atrasado
 * ou reconciliação tardia não podem "mover" o pagamento para hoje — isso daria
 * período a mais e confundiria a detecção de pagamento em dobro. Sem data válida
 * (ausente, ilegível ou no futuro), usa agora e registra para conferência.
 */
function paidAtValido(paidAt: string | undefined): string | null {
  const t = paidAt ? Date.parse(paidAt) : NaN;
  if (Number.isFinite(t) && t <= Date.now() + 5 * 60 * 1000) return new Date(t).toISOString();
  return null;
}
async function dataDoPagamento(
  payload: {
    paidAt?: string;
    chargeID?: string;
    correlationID?: string;
  },
  limite = Infinity,
): Promise<{ em: string; confirmada: boolean }> {
  const direto = paidAtValido(payload.paidAt);
  if (direto) return { em: direto, confirmada: true };
  // o evento não trouxe a data: pergunta à Woovi antes de usar o relógio local
  // nosso correlationID primeiro (sempre gravado e aceito pela Woovi)
  const ref = payload.correlationID ?? payload.chargeID;
  if (ref) {
    try {
      const res = await fetch(`https://api.woovi.com/api/v1/charge/${encodeURIComponent(ref)}`, {
        headers: { Authorization: wooviConfig().appId },
        signal: AbortSignal.timeout(tempoRestante(limite, 10000)),
      });
      if (res.ok) {
        const pa = ((await res.json().catch(() => null)) as WooviChargeResponse | null)?.charge
          ?.paidAt;
        const v = paidAtValido(pa);
        if (v) return { em: v, confirmada: true };
      }
    } catch {
      // cai no relógio local, marcado como não confirmado
    }
  }
  logger.error("[quest.billing] Pix pago sem data da Woovi: usando o horário do processamento");
  return { em: new Date().toISOString(), confirmada: false };
}

/** Aplica uma atualização de status vinda do webhook Woovi (autenticado). */
export async function applyWooviWebhook(
  payload: {
    correlationID?: string;
    chargeID?: string;
    status?: string;
    /** quando a Woovi diz que foi pago (data econômica do pagamento) */
    paidAt?: string;
  },
  opcoes: { semInvalidar?: boolean; limite?: number } = {},
): Promise<{ applied: boolean; reason?: string }> {
  const status = mapWooviStatus(payload.status);
  const base = supabaseAdmin
    .from("pix_charges")
    .select("id, status, shop_id, plan_code, paid_at, ativado_em, paid_at_confirmado")
    .limit(1);
  const selector = payload.correlationID
    ? base.eq("correlation_id", payload.correlationID)
    : payload.chargeID
      ? base.eq("gateway_charge_id", payload.chargeID)
      : null;
  if (!selector) return { applied: false, reason: "missing_identifier" };

  const { data: rows, error: lookupError } = await selector;
  if (lookupError) throw new Error("PIX_CHARGE_LOOKUP_FAILED");
  const existing = (rows ?? [])[0] as unknown as
    | {
        id: string;
        status: string;
        shop_id: string;
        plan_code: string;
        paid_at: string | null;
        ativado_em: string | null;
        paid_at_confirmado?: boolean | null;
      }
    | undefined;
  if (!existing) return { applied: false, reason: "unknown_charge" };
  if (existing.status === status) {
    // pago mas a ativação falhou antes: tenta de novo (idempotente por paid_at)
    // data provisória (relógio local) corrigida pela data real da Woovi ANTES
    // da ativação definitiva; depois de ativado, só registra a divergência
    let real = status === "paid" ? paidAtValido(payload.paidAt) : null;
    if (!real && status === "paid" && !existing.paid_at_confirmado && !existing.ativado_em) {
      const d = await dataDoPagamento(payload, opcoes.limite);
      if (d.confirmada) real = d.em;
    }
    if (real && !existing.paid_at_confirmado && real !== existing.paid_at) {
      if (!existing.ativado_em) {
        const { data: corrigiu, error: erroData } = await supabaseAdmin
          .from("pix_charges")
          .update({ paid_at: real, paid_at_confirmado: true } as never)
          .eq("id", existing.id)
          .is("ativado_em" as never, null)
          // só antes de qualquer ativação ser calculada: depois disso o plano
          // pode já ter sido gravado (e a marca ter falhado) — não recalcula
          .is("ativa_ate" as never, null)
          .select("id");
        if (erroData) throw new Error("PIX_CHARGE_UPDATE_FAILED");
        if (Array.isArray(corrigiu) && corrigiu.length === 1) existing.paid_at = real;
        else {
          // a ativação já foi calculada com a data provisória: segue com ela
          // (o mesmo período em toda repetição) e registra para conferência
          logger.error("[quest.billing] data do Pix chegou depois do cálculo: conferir período", {
            id: existing.id,
          });
        }
      } else {
        // já ativado: grava a data real e, se estava em "conferir" só pela data
        // incerta, decide agora pelo marco (nada é concedido: o plano já cobria)
        const depoisDaBarreira = await pagoDepoisDaBarreira(real);
        const { data: resolveu, error: erroConf } = await supabaseAdmin
          .from("pix_charges")
          .update({
            paid_at: real,
            paid_at_confirmado: true,
            ativacao_resultado: depoisDaBarreira ? "duplicado_manual" : "ja_coberto",
          } as never)
          .eq("id", existing.id)
          .eq("ativacao_resultado" as never, "conferir_manual" as never)
          .select("id");
        if (erroConf) throw new Error("PIX_CHARGE_UPDATE_FAILED");
        if (!Array.isArray(resolveu) || resolveu.length === 0) {
          logger.error("[quest.billing] data do Pix chegou depois da ativação: conferir período", {
            id: existing.id,
          });
        }
      }
    }
    if (status === "paid" && !existing.ativado_em) {
      await ativarPixPago(existing);
      try {
        const { liberarMeio } = await import("@/lib/billing/subscription-state.server");
        await liberarMeio(existing.shop_id, existing.id);
      } catch {
        logger.error("[quest.billing] falha ao liberar a reserva do Pix ativado");
      }
      return { applied: true, reason: "ativacao_retomada" };
    }
    if (status === "paid" && existing.ativado_em) {
      // já ativado: garante que a reserva do meio não ficou presa (a liberação
      // pode ter falhado na entrega anterior; liberar de novo é inofensivo)
      try {
        const { liberarMeio } = await import("@/lib/billing/subscription-state.server");
        await liberarMeio(existing.shop_id, existing.id);
      } catch {
        logger.error("[quest.billing] falha ao liberar a reserva do Pix ativado");
      }
    }
    return { applied: false, reason: "no_change" };
  }
  if (!transicaoPermitida(existing.status, status)) {
    // evento atrasado ou fora de ordem (ex.: "ativo" depois de "pago"): ignora
    logger.error("[quest.billing] transição de Pix ignorada", {
      de: existing.status,
      para: status,
    });
    return { applied: false, reason: "transicao_ignorada" };
  }

  const pago = status === "paid" ? await dataDoPagamento(payload, opcoes.limite) : null;
  const pagoEm = pago?.em ?? null;
  const { data: updatedCharge, error: chargeErr } = await supabaseAdmin
    .from("pix_charges")
    .update({
      status,
      updated_at: new Date().toISOString(),
      ...(pagoEm ? { paid_at: pagoEm, paid_at_confirmado: pago?.confirmada ?? false } : {}),
    } as never)
    .eq("id", existing.id)
    // atômico: só aplica se ninguém mudou o status desde a leitura
    .eq("status", existing.status)
    .select("id")
    .maybeSingle();
  // Este é o webhook que confirma o Pix da ASSINATURA. Falhar calado aqui
  // significa cliente que pagou e continua constando como não pago.
  if (chargeErr) {
    logger.error("[billing] status do Pix da assinatura sem confirmacao");
    throw new Error("PIX_CHARGE_UPDATE_FAILED");
  }
  if (!updatedCharge) {
    // outra entrega mudou o status no meio: a Woovi reenvia, e a próxima
    // entrega lê o estado novo
    throw new Error("PIX_CHARGE_UPDATE_FAILED");
  }

  if (status === "paid") {
    // pagou este: qualquer outro QR pendente da loja não pode mais ser pago
    // (normalmente não há — o índice só deixa um; acontece quando um QR antigo
    // substituído é pago). Melhor esforço: a reconciliação repete.
    try {
      const { error: erroSub } = await supabaseAdmin
        .from("pix_charges")
        .update({
          status: "cancelled",
          invalidar_na_woovi: true,
          updated_at: new Date().toISOString(),
        } as never)
        .eq("shop_id", existing.shop_id)
        .eq("status", "pending")
        .neq("id", existing.id);
      if (erroSub) throw erroSub;
      if (!opcoes.semInvalidar) await invalidarQrsSubstituidos(existing.shop_id);
    } catch {
      logger.error("[quest.billing] falha ao invalidar outro QR da loja paga", {
        shopId: existing.shop_id,
      });
    }
  }

  // A ativação do plano acontece aqui, no único ponto por onde o status de uma
  // cobrança Woovi muda (webhook e reconciliação), e é recuperável: se falhar,
  // ativado_em fica vazio e a próxima entrega tenta de novo.
  if (status === "paid") {
    await ativarPixPago({ ...existing, paid_at: pagoEm });
  }
  // o Pix saiu de "pendente" (pago, vencido, falhou, estornado): não há mais o
  // que pagar nele — desfaz a reserva do meio (dono = o próprio Pix)
  if (status !== "pending") {
    try {
      const { liberarMeio } = await import("@/lib/billing/subscription-state.server");
      await liberarMeio(existing.shop_id, existing.id);
    } catch {
      logger.error("[quest.billing] falha ao liberar a reserva do Pix encerrado");
    }
  }

  return { applied: true };
}

/**
 * Transições aceitas (só para frente):
 * - pendente → qualquer estado final;
 * - qualquer estado não pago → pago (a Woovi confirmou o dinheiro, mesmo tarde);
 * - pago → estornado.
 * Nada volta para "pendente", e "pago" só sai por estorno.
 */
function transicaoPermitida(de: string, para: string): boolean {
  if (para === "pending") return false;
  if (de === "pending") return true;
  if (para === "paid") return de !== "paid" && de !== "refunded";
  if (de === "paid") return para === "refunded";
  return false;
}

/**
 * Ativa o plano de um Pix pago e marca ativado_em. Idempotente: o vencimento
 * sai de paid_at (não de "agora"), então repetir depois de uma falha dá o
 * mesmo resultado.
 */
async function ativarPixPago(c: {
  id: string;
  shop_id: string;
  plan_code: string;
  paid_at: string | null;
}): Promise<void> {
  // uma ativação por loja de cada vez (a decisão aplicado/duplicado depende do
  // plano que a anterior gravou)
  const dono = crypto.randomUUID();
  const { data: tomou, error: erroTrava } = await supabaseAdmin.rpc(
    "brizu_tomar_ativacao_pix" as never,
    { _shop_id: c.shop_id, _dono: dono } as never,
  );
  if (erroTrava) throw new Error("PIX_STATUS_UNAVAILABLE");
  // outra ativação da loja em andamento: a próxima entrega (ou a varredura) refaz
  if (tomou !== true) throw new Error("PIX_ATIVACAO_EM_ANDAMENTO");
  // antes de cada escrita: confirma que a trava ainda é desta execução (e a
  // renova). Se outra a tomou (esta travou por mais que o prazo), para aqui.
  const garantirTrava = async () => {
    const { data: ainda, error: erroRenova } = await supabaseAdmin.rpc(
      "brizu_renovar_ativacao_pix" as never,
      { _shop_id: c.shop_id, _dono: dono } as never,
    );
    if (erroRenova) throw new Error("PIX_STATUS_UNAVAILABLE");
    if (ainda !== true) throw new Error("PIX_ATIVACAO_EM_ANDAMENTO");
  };
  try {
    await ativarPixPagoSemTrava(c, garantirTrava);
  } finally {
    const { error: erroSolta } = await supabaseAdmin.rpc(
      "brizu_soltar_ativacao_pix" as never,
      { _shop_id: c.shop_id, _dono: dono } as never,
    );
    if (erroSolta)
      logger.error("[quest.billing] falha ao soltar a trava de ativação", { id: c.id });
  }
}

async function ativarPixPagoSemTrava(
  c: {
    id: string;
    shop_id: string;
    plan_code: string;
    paid_at: string | null;
  },
  garantirTrava: () => Promise<void>,
): Promise<void> {
  let plano: { tier: PlanTier; cycle: "monthly" | "sixMonth" | "yearly" };
  try {
    plano = parsePlanCode(c.plan_code);
  } catch {
    // pago sem plano reconhecível: nada é concedido e vai para a fila manual
    // explícita (ativacao_resultado = 'plano_invalido_manual'); sem isso a loja
    // ficaria bloqueada para sempre nos dois meios
    logger.error("[quest.billing] Pix pago com plan_code inválido: tratamento manual", {
      id: c.id,
    });
    await garantirTrava();
    await marcarAtivacao(c.id, "plano_invalido_manual");
    return;
  }
  const ativaAte = await vencimentoDoPix(c, plano.cycle, garantirTrava);
  // nunca encurta (qualquer origem): se o plano já vai até lá, não regrava; e um
  // vencimento que já passou (pagamento muito antigo) não é aplicado
  const loja = await lerPlanoDaLoja(c.shop_id);
  const jaCobre =
    (loja.status === "active" || loja.status === "trialing") &&
    !!loja.vence &&
    Date.parse(loja.vence) >= Date.parse(ativaAte);
  // qualquer status: o vencimento gravado nunca fica menor que o atual
  const ateGravar =
    loja.vence && Date.parse(loja.vence) > Date.parse(ativaAte) ? loja.vence : ativaAte;
  const passou = Date.parse(ativaAte) <= Date.now();
  let resultado:
    | "aplicado"
    | "ja_coberto"
    | "vencido_manual"
    | "duplicado_manual"
    | "conferir_manual";
  // o plano já reflete exatamente ESTE Pix (ativação feita, marca falhou antes)
  const propria =
    loja.origem === "woovi" && !!loja.vence && Date.parse(loja.vence) === Date.parse(ativaAte);
  // ordem da decisão (as ativações da loja são serializadas pela trava):
  // 1) o plano já reflete ESTE Pix → aplicado (a marca tinha falhado antes);
  // 2) outro Pix da loja, pago perto deste, JÁ foi aplicado → pagamento em
  //    dobro: fila de estorno (nada concedido);
  // 3) plano já cobre por outro motivo → ja_coberto (alerta se outro meio);
  // 4) período já encerrado → vencido_manual; 5) senão, aplica.
  if (propria) {
    resultado = "aplicado";
  } else if (await outroPixAplicadoPerto(c)) {
    logger.error("[quest.billing] Pix pago em duplicidade: estorno manual", { id: c.id });
    resultado = "duplicado_manual";
  } else if (jaCobre && loja.origem !== "woovi" && !(await dataDoPagamentoConfirmada(c.id))) {
    // sem a data real do pagamento não dá para dizer se é anterior ou posterior
    // à barreira: conferência manual (nunca estorno nem "ok" pela data provisória)
    logger.error("[quest.billing] Pix pago sem data confirmada e plano coberto: conferir", {
      id: c.id,
    });
    resultado = "conferir_manual";
  } else if (jaCobre && loja.origem !== "woovi" && (await pagoDepoisDaBarreira(c.paid_at))) {
    // pago por Pix com o plano já coberto por outro meio (ex.: Stripe): dinheiro
    // sem contrapartida — fila de estorno/crédito, nunca "ok" silencioso
    logger.error("[quest.billing] Pix pago com plano já coberto por outro meio: estorno manual", {
      id: c.id,
    });
    resultado = "duplicado_manual";
  } else if (jaCobre) {
    // pagamento ANTERIOR à barreira (histórico já aplicado no passado, só sem a
    // marca) = ja_coberto; pago DEPOIS dela com o plano já coberto = dinheiro
    // sem contrapartida: fila de estorno/crédito
    if (await pagoDepoisDaBarreira(c.paid_at)) {
      logger.error("[quest.billing] Pix pago com o plano já coberto: estorno manual", {
        id: c.id,
      });
      resultado = "duplicado_manual";
    } else resultado = "ja_coberto";
  } else if (passou) {
    // o período pago já acabou sem o plano refletir: não concede sozinho
    // (fila de tratamento manual: ativacao_resultado = 'vencido_manual')
    logger.error("[quest.billing] Pix pago com período já encerrado: tratamento manual", {
      id: c.id,
    });
    resultado = "vencido_manual";
  } else {
    await garantirTrava();
    await activateShopFromPixCharge(c.shop_id, plano.tier, plano.cycle, ateGravar);
    resultado = "aplicado";
  }
  await garantirTrava();
  await marcarAtivacao(c.id, resultado);
}

/** A data do pagamento veio da Woovi (e não do relógio local)? */
async function dataDoPagamentoConfirmada(id: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("pix_charges")
    .select("paid_at_confirmado" as never)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
  return (
    (data as unknown as { paid_at_confirmado: boolean | null } | null)?.paid_at_confirmado === true
  );
}

/** O pagamento é posterior à migração da barreira (marco checkout_um_meio)? */
async function pagoDepoisDaBarreira(paidAt: string | null): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("brizu_marcos" as never)
    .select("em")
    .eq("nome" as never, "checkout_um_meio" as never)
    .maybeSingle();
  if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
  const marco = (data as unknown as { em: string } | null)?.em;
  // sem marco ou sem data: trata como posterior (vai para conferência, nunca some)
  if (!marco || !paidAt) return true;
  return Date.parse(paidAt) >= Date.parse(marco);
}

/** Marca o resultado da ativação; a marca TEM de ser confirmada (senão os dois meios seguem bloqueados). */
async function marcarAtivacao(id: string, resultado: string): Promise<void> {
  const { data: marcou, error } = await supabaseAdmin
    .from("pix_charges")
    .update({ ativado_em: new Date().toISOString(), ativacao_resultado: resultado } as never)
    .eq("id", id)
    .is("ativado_em" as never, null)
    .select("id");
  if (error) throw new Error("PIX_ATIVACAO_SEM_MARCA");
  if (!Array.isArray(marcou) || marcou.length !== 1) {
    // outra entrega pode ter marcado antes: confere
    const { data: linha, error: erroL } = await supabaseAdmin
      .from("pix_charges")
      .select("ativado_em" as never)
      .eq("id", id)
      .maybeSingle();
    const ja = (linha as unknown as { ativado_em: string | null } | null)?.ativado_em;
    if (erroL || !ja) throw new Error("PIX_ATIVACAO_SEM_MARCA");
  }
}

/**
 * Outro Pix da mesma loja, pago a até 2 dias deste, que JÁ concedeu o plano?
 * (pagamento em dobro). Só os já aplicados contam: com a trava por loja, o
 * primeiro a ser processado aplica e o seguinte vê o anterior aqui.
 */
async function outroPixAplicadoPerto(c: {
  id: string;
  shop_id: string;
  paid_at: string | null;
}): Promise<boolean> {
  if (!c.paid_at) return false;
  const t = Date.parse(c.paid_at);
  const { data, error } = await supabaseAdmin
    .from("pix_charges")
    .select("id")
    .eq("shop_id", c.shop_id)
    .eq("status", "paid")
    .neq("id", c.id)
    .eq("ativacao_resultado" as never, "aplicado" as never)
    .gte("paid_at", new Date(t - 2 * DIA_MS).toISOString())
    .lte("paid_at", new Date(t + 2 * DIA_MS).toISOString())
    .limit(1);
  if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
  return (data ?? []).length > 0;
}

/** Renovação por Pix só abre nos últimos dias do plano. */
const JANELA_RENOVACAO_MS = 7 * DIA_MS;
/** Reserva do meio antes de falar com a Woovi (estendida depois do QR gravado). */
const RESERVA_INICIAL_MS = 15 * 60 * 1000;

async function lerPlanoDaLoja(
  shopId: string,
): Promise<{ status: string | null; vence: string | null; origem: string | null }> {
  const { data, error } = await supabaseAdmin
    .from("shops")
    .select("plan_status, plan_expires_at, plan_origem" as never)
    .eq("id", shopId)
    .maybeSingle();
  if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
  const l = data as unknown as {
    plan_status?: string | null;
    plan_expires_at?: string | null;
    plan_origem?: string | null;
  } | null;
  return {
    status: l?.plan_status ?? null,
    vence: l?.plan_expires_at ?? null,
    origem: l?.plan_origem ?? null,
  };
}

/**
 * Vencimento que este Pix dá ao plano: max(pagamento, vencimento atual do plano
 * por Pix) + dias do ciclo. Calculado UMA vez e gravado no Pix (ativa_ate):
 * qualquer repetição usa o mesmo valor.
 */
async function vencimentoDoPix(
  c: { id: string; shop_id: string; paid_at: string | null },
  ciclo: "monthly" | "sixMonth" | "yearly",
  garantirTrava: () => Promise<void>,
): Promise<string> {
  const ler = async () => {
    const { data, error } = await supabaseAdmin
      .from("pix_charges")
      .select("ativa_ate" as never)
      .eq("id", c.id)
      .maybeSingle();
    if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
    return (data as unknown as { ativa_ate: string | null } | null)?.ativa_ate ?? null;
  };
  const gravado = await ler();
  if (gravado) return gravado;
  const dias = ciclo === "yearly" ? 366 : ciclo === "sixMonth" ? 183 : 31;
  const pago = c.paid_at ? Date.parse(c.paid_at) : Date.now();
  const loja = await lerPlanoDaLoja(c.shop_id);
  const fimAtual =
    loja.origem === "woovi" &&
    (loja.status === "active" || loja.status === "trialing") &&
    loja.vence
      ? Date.parse(loja.vence)
      : 0;
  // renovação antecipada soma ao vencimento atual; mas só quando ESTE pagamento
  // é a renovação dele (vencimento dentro da janela de renovação + validade do
  // QR). Pix antigo retomado depois não empilha sobre um plano renovado por outro
  // pagamento — conta a partir do próprio pagamento (e não encurta nada)
  const renovaEste = fimAtual > 0 && fimAtual <= pago + JANELA_RENOVACAO_MS + DIA_MS + FOLGA_PIX_MS;
  const alvo = new Date(Math.max(pago, renovaEste ? fimAtual : 0) + dias * DIA_MS).toISOString();
  await garantirTrava();
  const { error } = await supabaseAdmin
    .from("pix_charges")
    .update({ ativa_ate: alvo } as never)
    .eq("id", c.id)
    .is("ativa_ate" as never, null);
  if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
  // quem gravou primeiro vale (outra entrega pode ter calculado junto)
  return (await ler()) ?? alvo;
}

/**
 * Ativa (ou renova) a assinatura do tenant a partir de uma cobranca Pix paga.
 * Pix e pagamento avulso, nao assinatura recorrente: cada pagamento estende a
 * validade a partir do momento do pagamento (paid_at).
 */
async function activateShopFromPixCharge(
  shopId: string,
  tier: PlanTier,
  cycle: "monthly" | "sixMonth" | "yearly",
  ativaAte: string,
): Promise<void> {
  const planCode = `${tier}_${cycle}`;
  const { updateSubscriptionState } = await import("@/lib/billing/subscription-state.server");
  await updateSubscriptionState({
    shopId,
    status: "active",
    plan: tier,
    cycle,
    gateway: "woovi",
    expiresAt: ativaAte,
    metadata: { source: "pix", planCode },
  });
}

/**
 * Varredura de reconciliacao: pergunta a Woovi o estado real das cobrancas que
 * seguem pendentes e aplica a mesma transicao do webhook. Existe porque webhook
 * se perde -- sem isto o Pix seria "confia no callback e reza".
 */
export async function reconcilePendingPixCharges(): Promise<{
  checked: number;
  updated: number;
  failed: number;
}> {
  const { appId } = wooviConfig();
  // orçamento de tempo da rotina INTEIRA (invalidação, pendências e retomadas):
  // a rota de cron não pode estourar o tempo da plataforma; o que sobrar fica
  // para a próxima execução
  const limite = Date.now() + 80_000;
  try {
    await invalidarQrsSubstituidos();
  } catch {
    logger.error("[quest.billing] invalidação de QRs substituídos não rodou");
  }

  // TODAS as pendências (sem janela de idade): uma pendência sem resposta final
  // bloqueia os dois meios da loja, então nunca pode sair da varredura. As mais
  // antigas primeiro; 404 encerra e libera, e o lote anda a cada execução.
  const { data: pending, error: pendingError } = await supabaseAdmin
    .from("pix_charges")
    .select("id, shop_id, br_code, created_at, correlation_id, gateway_charge_id")
    .eq("status", "pending")
    .order("updated_at", { ascending: true })
    .limit(200);
  if (pendingError) throw new Error("PIX_RECONCILE_QUERY_FAILED");

  const rows = (pending ?? []) as Array<{
    id: string;
    shop_id?: string;
    br_code?: string | null;
    created_at?: string;
    correlation_id: string | null;
    gateway_charge_id: string | null;
  }>;

  let updated = 0;
  let failed = 0;
  for (const row of rows) {
    if (Date.now() + 2000 > limite) break;
    // nosso correlationID primeiro (sempre gravado e aceito pela Woovi)
    const ref = row.correlation_id ?? row.gateway_charge_id;
    if (!ref) {
      failed++;
      continue;
    }
    try {
      const res = await fetch(`https://api.woovi.com/api/v1/charge/${encodeURIComponent(ref)}`, {
        headers: { Authorization: appId },
        signal: AbortSignal.timeout(tempoRestante(limite, 15000)),
      });
      if (res.status === 404) {
        if (await cobrancaInexistente(row, limite)) updated++;
        continue;
      }
      if (!res.ok) throw new Error("PIX_RECONCILE_PROVIDER_FAILED");
      const data = (await res.json().catch(() => null)) as WooviChargeResponse | null;
      const status = data?.charge?.status;
      if (
        !status ||
        !["COMPLETED", "ACTIVE", "EXPIRED", "FAILED", "REFUNDED"].includes(status.toUpperCase())
      ) {
        throw new Error("PIX_RECONCILE_PROVIDER_RESPONSE_INVALID");
      }
      if (status.toUpperCase() === "ACTIVE") {
        // ainda vale: vencimento e reserva pelo da Woovi (mesmo caminho da conferência)
        await aplicarAtivoDaWoovi(row, data?.charge, ref);
      }
      const applied = await applyWooviWebhook(
        {
          correlationID: row.correlation_id ?? undefined,
          chargeID: row.correlation_id ? undefined : (row.gateway_charge_id ?? undefined),
          status,
          paidAt: data?.charge?.paidAt,
        },
        { limite },
      );
      if (applied.applied) updated++;
      else if (applied.reason !== "no_change") failed++;
      if (!applied.applied) {
        // conferida sem mudança (ainda ativa): vai para o fim da fila
        try {
          const { error: erroFila } = await supabaseAdmin
            .from("pix_charges")
            .update({ updated_at: new Date().toISOString() })
            .eq("id", row.id)
            .eq("status", "pending");
          if (erroFila) throw erroFila;
        } catch {
          logger.error("[quest.billing] falha ao reordenar pendência", { id: row.id });
        }
      }
    } catch {
      failed++;
      logger.error("[quest.billing] reconciliacao Pix incompleta para uma cobranca");
      // vai para o fim da fila: uma pendência que sempre falha não impede as
      // outras de serem conferidas nas próximas execuções
      try {
        const { error: erroFila } = await supabaseAdmin
          .from("pix_charges")
          .update({ updated_at: new Date().toISOString() })
          .eq("id", row.id)
          .eq("status", "pending");
        if (erroFila) throw erroFila;
      } catch {
        logger.error("[quest.billing] falha ao reordenar pendência", { id: row.id });
      }
    }
  }

  // melhor esforço: não derruba a varredura principal
  try {
    // Pix pagos cuja ativação do plano falhou: retoma (idempotente por paid_at)
    const { data: semAtivar, error: erroSemAtivar } = await supabaseAdmin
      .from("pix_charges")
      .select("id, shop_id, plan_code, paid_at")
      .eq("status", "paid")
      .is("ativado_em" as never, null)
      .order("paid_at", { ascending: true })
      .limit(50);
    if (erroSemAtivar) throw erroSemAtivar;
    for (const c of (semAtivar ?? []) as Array<{
      id: string;
      shop_id: string;
      plan_code: string;
      paid_at: string | null;
    }>) {
      if (Date.now() > limite) break;
      try {
        await ativarPixPago(c);
      } catch {
        logger.error("[quest.billing] ativação de Pix pago ainda pendente", { id: c.id });
      }
    }
  } catch {
    logger.error("[quest.billing] retomada de ativações de Pix não rodou");
  }
  return { checked: rows.length, updated, failed };
}
