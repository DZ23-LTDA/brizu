/**
 * Quest — Billing server-side (§15 Stripe + §16 Woovi/PIX).
 *
 * - Nenhum price_id/product_id/API key trafega para o frontend: o checkout do
 *   plano (createStripeCheckout) usa o serviço único abrirCheckoutDoPlano, com o
 *   preço do catálogo, lista branca e conferência de valor.
 * - Status de assinatura só muda via webhook assinado (§15), nunca pelo
 *   retorno do browser.
 * - PIX: correlationID único (idempotência real), charge persistida em
 *   pix_charges, reconciliação via webhook Woovi autenticado.
 */
import { linkParaATelaDaLoja } from "@/lib/loja/link-para-a-tela";
import { ErroConfigStripe, ambienteStripe, origemDoCheckout } from "@/lib/financeiro/stripe.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import Stripe from "stripe";
import { logger } from "@/lib/infra/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  avisarAPlataforma,
  resolverAvisoDaPlataforma,
} from "@/lib/plataforma/aviso-da-plataforma.server";
import {
  DIAS_DO_CICLO,
  PLAN_TIERS,
  nomeComercial,
  parsePlanCode,
  planCode as codigoDoPlano,
  resolveStripePrice,
  valorCentavos,
  type CicloVendido,
  type PlanTier,
} from "@/lib/financeiro/billing/catalog";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do
// Supabase. Client sem tipagem para as tabelas novas — o contrato de
// colunas é garantido pela migration + rehearsal.

import type {
  BillingPlanOption,
  BillingSubscriptionSummary,
  PaymentStatus,
} from "@/lib/contracts/billing.contract";

/* --------------------------------- plans -------------------------------- */

// código do plano, tier, ciclo e valor vêm do catálogo único (@/lib/financeiro/billing/catalog)

const ROTULO_DO_CICLO: Record<CicloVendido, string> = {
  monthly: "mensal",
  yearly: "anual",
  sixMonth: "semestral",
};
const INTERVALO_DO_CICLO = { monthly: "month", yearly: "year", sixMonth: "sixMonth" } as const;

export function listPlans(): BillingPlanOption[] {
  const options: BillingPlanOption[] = [];
  for (const tier of PLAN_TIERS) {
    for (const ciclo of ["monthly", "yearly", "sixMonth"] as const) {
      options.push({
        planCode: codigoDoPlano(tier, ciclo),
        name: `${nomeComercial(tier)} (${ROTULO_DO_CICLO[ciclo]})`,
        // valor sempre do catálogo; Pix liberado em todos os ciclos (decisão do dono, 2026-11-25)
        amountCents: valorCentavos(tier, ciclo),
        interval: INTERVALO_DO_CICLO[ciclo],
        methods: ["CARD_SUBSCRIPTION", "PIX"],
      });
    }
  }
  return options;
}

/* ------------------------------- Stripe --------------------------------- */

function stripeConfig() {
  try {
    return { env: ambienteStripe() };
  } catch (e) {
    // ambiente inválido/ambíguo é configuração ERRADA, não ausência: NUNCA vira
    // STRIPE_NOT_CONFIGURED (que o checkout trata como "indisponível" e libera
    // outro meio). Sobe com código próprio; qualquer outro erro sobe como está.
    if (!(e instanceof ErroConfigStripe)) throw e;
    logger.error("[billing] ambiente da Stripe mal configurado", { code: e.code });
    throw new Error("STRIPE_CONFIG_INVALID", { cause: e });
  }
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
    // o webhook grava o lookup_key OU o price_id da Stripe: os dois passam pelo
    // mesmo resolvedor do catálogo (antes, um price_id virava "planCode" cru)
    const plano = resolveStripePrice(sub.price_id);
    return {
      shopId,
      method: "CARD_SUBSCRIPTION",
      status: STRIPE_STATUS_MAP[sub.status] ?? "pending",
      planCode: plano ? codigoDoPlano(plano.tier, plano.cycle) : null,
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

/**
 * Adaptador do contrato HTTP `POST /api/shops/:shopId/billing/stripe/checkout`.
 * Quem decide se e quanto se cobra é o serviço único `abrirCheckoutDoPlano`
 * (src/lib/financeiro/billing/checkout-do-plano.server.ts), o mesmo da tela /checkout. Aqui
 * só o código do plano vira tier/ciclo e o resultado vira os códigos que a rota
 * traduz em status HTTP.
 */
export async function createStripeCheckout(
  shopId: string,
  planCode: string,
  userId: string,
): Promise<{ checkoutUrl: string }> {
  const { tier, cycle } = parsePlanCode(planCode);
  const { abrirCheckoutDoPlano } =
    await import("@/lib/financeiro/billing/checkout-do-plano.server");
  const r = await abrirCheckoutDoPlano({ shopId, userId, tier, ciclo: cycle, caminho: "api" });
  switch (r.tipo) {
    case "ok":
      return { checkoutUrl: r.url };
    case "proibido":
      throw new Error("FORBIDDEN");
    case "config_invalida":
      throw new Error("STRIPE_CONFIG_INVALID");
    // SÓ nenhuma chave configurada
    case "indisponivel":
      throw new Error("STRIPE_NOT_CONFIGURED");
    case "tentar_de_novo":
      throw new Error("CHECKOUT_TENTAR_DE_NOVO");
    case "ambigua":
      throw new Error("CHECKOUT_RESPOSTA_PERDIDA");
    case "ja_assinado":
      throw new Error("CHECKOUT_JA_ASSINADO");
    case "aguardando_pagamento":
      throw new Error("CHECKOUT_AGUARDANDO_PAGAMENTO");
    case "pix_em_dia":
      throw new Error("PIX_EM_DIA");
    case "preco_inexistente":
      throw new Error("PRICE_NOT_FOUND");
    case "preco_divergente":
      throw new Error("PRICE_MISMATCH");
    // a rota da API recusa o app nativo antes (recusarCompraDePlanoNoApp)
    case "app_nativo":
      throw new Error("FORBIDDEN");
  }
}

/**
 * Página do provedor com o cartão e as faturas da dona. Só abre um cadastro que já existe: criar
 * cliente aqui deixava um cadastro vazio na Stripe para loja em teste, no Pix ou com plano liberado
 * pela equipe, e outro repetido a cada leitura que falhasse.
 */
export async function openStripePortal(
  shopId: string,
  userId: string,
): Promise<{ portalUrl: string }> {
  const { createStripeClient } = await import("@/lib/financeiro/stripe.server");
  const { env } = stripeConfig();

  let stripe: Stripe;
  try {
    stripe = createStripeClient(env);
  } catch (e) {
    // só a ausência de chave é "não configurada"; chave trocada/malformada ou em
    // conflito é configuração errada (correção 2b)
    if (e instanceof ErroConfigStripe && e.code === "STRIPE_NOT_CONFIGURED") {
      throw new Error("STRIPE_NOT_CONFIGURED", { cause: e });
    }
    logger.error("[billing] chave da Stripe mal configurada (portal)", {
      code: e instanceof ErroConfigStripe ? e.code : "STRIPE_ERRO",
    });
    throw new Error("STRIPE_CONFIG_INVALID", { cause: e });
  }

  const { cadastroNaStripe } = await import("@/lib/financeiro/billing/cartao-e-faturas.server");
  const cadastro = await cadastroNaStripe(shopId, userId, env);
  if (cadastro.tipo === "de_outra_pessoa") throw new Error("FORBIDDEN");
  if (cadastro.tipo === "misturado") throw new Error("CADASTRO_MISTURADO");
  if (cadastro.tipo === "sem_cadastro") throw new Error("SEM_CADASTRO_NO_PROVEDOR");

  const siteOrigin = origemDoCheckout();
  const portal = await stripe.billingPortal.sessions.create({
    customer: cadastro.clienteId,
    return_url: `${siteOrigin}${linkParaATelaDaLoja(shopId, "assinaturas")}`,
  });
  return { portalUrl: portal.url };
}

/* ----------------------------- Woovi / PIX ------------------------------ */

function wooviConfig(): { appId: string } {
  const appId = lerAmbiente("WOOVI_APP_ID")?.trim();
  if (!appId) throw new Error("WOOVI_NOT_CONFIGURED");
  return { appId };
}

interface WooviChargeResponse {
  charge?: {
    correlationID?: string;
    /** centavos; a cobrança Pix é sempre em reais, e a Woovi não manda campo de moeda */
    value?: number;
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

const SITUACAO_DA_WOOVI = {
  COMPLETED: "paid",
  ACTIVE: "pending",
  EXPIRED: "cancelled",
  FAILED: "failed",
  REFUNDED: "refunded",
} as const satisfies Record<string, PaymentStatus>;
type SituacaoNaWoovi = keyof typeof SITUACAO_DA_WOOVI;

type PixConsultado = {
  id: string;
  shop_id: string;
  correlation_id: string;
  amount_cents: number;
};
type CobrancaDaWoovi = NonNullable<WooviChargeResponse["charge"]> & { status: SituacaoNaWoovi };

const enderecoNaWoovi = (codigo: string) =>
  `https://api.woovi.com/api/v1/charge/${encodeURIComponent(codigo)}`;

/**
 * Único lugar que lê a situação de um Pix. Só vale a resposta da Woovi com o nosso código e o nosso valor: o aviso do
 * webhook e qualquer cobrança diferente não mudam nada. Woovi fora do ar ou resposta incompleta é erro.
 */
async function consultarNaWoovi(
  pix: PixConsultado,
  limite = Infinity,
): Promise<CobrancaDaWoovi | "inexistente" | "divergente"> {
  const res = await fetch(enderecoNaWoovi(pix.correlation_id), {
    headers: { Authorization: wooviConfig().appId },
    signal: AbortSignal.timeout(tempoRestante(limite, 15_000)),
  });
  if (res.status === 404) return "inexistente";
  if (!res.ok) throw new Error("PIX_WOOVI_NAO_CONFERIDO");
  const charge = ((await res.json().catch(() => null)) as WooviChargeResponse | null)?.charge;
  const status = (charge?.status ?? "").toUpperCase();
  if (!charge || !Object.hasOwn(SITUACAO_DA_WOOVI, status)) {
    throw new Error("PIX_WOOVI_NAO_CONFERIDO");
  }
  if (charge.correlationID !== pix.correlation_id || charge.value !== pix.amount_cents) {
    logger.error("[quest.billing] a Woovi devolveu cobrança com código ou valor diferente", {
      id: pix.id,
    });
    const { registrarCobrancaDivergente } =
      await import("@/lib/financeiro/billing/aviso-pagamento-desfeito.server");
    await registrarCobrancaDivergente(pix.shop_id, pix.id, {
      esperado: pix.amount_cents,
      recebido: charge.value ?? null,
    });
    return "divergente";
  }
  return { ...charge, status: status as SituacaoNaWoovi };
}

/**
 * Pix pago cuja ativação do plano ainda não foi confirmada (ativado_em vazio):
 * tenta ativar de novo e devolve true enquanto a ativação não estiver gravada.
 * Enquanto for true, nenhum dos dois meios emite nova cobrança.
 */
async function retomarPixPagoSemAtivacao(shopId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("pix_charges")
    .select("id, shop_id, plan_code, paid_at")
    .eq("shop_id", shopId)
    .eq("status", "paid")
    .is("ativado_em", null)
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
  l: PixConsultado & { expires_at: string | null; created_at: string },
  limite: number,
): Promise<boolean> {
  const cobranca = await consultarNaWoovi(l, Math.min(limite, Date.now() + 8000));
  if (cobranca === "inexistente") return true;
  // o que não confere só deixa de prender a loja quando ninguém mais pode pagar o QR
  if (cobranca === "divergente") return pareceVencido(l);
  if (cobranca.status === "COMPLETED") {
    // já estamos invalidando: não dispara outra invalidação (sem recursão)
    const r = await aplicarRespostaDaWoovi(l.id, cobranca, { semInvalidar: true });
    // só está resolvido se a linha local foi achada (pagamento registrado)
    return r.reason !== "unknown_charge";
  }
  if (cobranca.status !== "ACTIVE") return true;
  const del = await fetch(enderecoNaWoovi(l.correlation_id), {
    method: "DELETE",
    headers: { Authorization: wooviConfig().appId },
    signal: AbortSignal.timeout(tempoRestante(limite, 8000)),
  });
  return del.ok;
}

export async function invalidarQrsSubstituidos(shopId?: string): Promise<number> {
  let consulta = supabaseAdmin
    .from("pix_charges")
    .select("id, shop_id, correlation_id, amount_cents, expires_at, created_at")
    .eq("invalidar_na_woovi", true);
  if (shopId) consulta = consulta.eq("shop_id", shopId);
  // no checkout de uma loja, lote curto (a requisição do cliente espera);
  // a varredura do servidor faz o grosso
  const LOTE = shopId ? 5 : 50;
  // as menos tentadas primeiro (quem falha vai para o fim)
  const { data, error } = await consulta.order("updated_at", { ascending: true }).limit(LOTE);
  if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
  const linhas = data ?? [];
  if (!linhas.length) return 0;
  let restam = 0;
  // orçamento de tempo: no checkout a pessoa espera; na varredura, o cron.
  // O que não couber continua marcado (e bloqueando) para a próxima vez.
  const limite = Date.now() + (shopId ? 20_000 : 40_000);
  for (const [n, l] of linhas.entries()) {
    if (Date.now() + 2000 > limite) {
      restam += linhas.length - n;
      break;
    }
    // só a Woovi libera um QR substituído: sem a Woovi configurada ele segue
    // marcado (e bloqueando) — a liberação manual, depois de conferir no painel
    // da Woovi, é zerar invalidar_na_woovi da linha
    let resolvido = false;
    try {
      resolvido = await invalidarUmQr(l, limite);
    } catch {
      resolvido = false;
    }
    if (resolvido) {
      const { error: erroMarca } = await supabaseAdmin
        .from("pix_charges")
        .update({ invalidar_na_woovi: false })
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
    let sobra = supabaseAdmin.from("pix_charges").select("id").eq("invalidar_na_woovi", true);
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
  // não confere e já perdeu a validade: a plataforma foi avisada, e a loja pode pagar por outro meio
  if (estado === "divergente" && pareceVencido(linha)) return null;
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
  shop_id: string;
  correlation_id: string;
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
async function cobrancaInexistente(l: {
  id: string;
  br_code?: string | null;
  shop_id: string;
  created_at?: string;
}): Promise<boolean> {
  // um 404 pode ser atraso de propagação na Woovi: nada é encerrado antes de
  // 1 h, com ou sem QR gravado (sem QR, o cliente nunca recebeu o código Pix:
  // a tela só mostra o QR depois de gravá-lo)
  if (criadoHaMenosDe(l, 60 * 60 * 1000)) return false;
  if (l.br_code) {
    logger.error("[quest.billing] Woovi não conhece um Pix com QR: encerrado", { id: l.id });
  }
  await encerrarRegistro(l.id);
  const { liberarMeio } = await import("@/lib/financeiro/billing/subscription-state.server");
  await liberarMeio(l.shop_id, l.id);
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
    const { reservarMeio } = await import("@/lib/financeiro/billing/subscription-state.server");
    await reservarMeio(l.shop_id, "woovi", l.id, new Date(vence + FOLGA_PIX_MS));
  } catch {
    logger.error("[quest.billing] falha ao estender a reserva do Pix", { id: l.id });
  }
}

async function aplicarAtivoDaWoovi(
  l: { id: string; br_code?: string | null; shop_id?: string },
  charge: CobrancaDaWoovi,
): Promise<void> {
  if (!l.br_code && charge.brCode) {
    // a cobrança existe e ainda vale: grava o QR que se perdeu
    const { error: erroQr } = await supabaseAdmin
      .from("pix_charges")
      .update({
        gateway_charge_id: charge.globalID ?? charge.correlationID,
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
    const vence = Math.max(vencimentoDaCobranca(charge), Date.now() + 60 * 60 * 1000);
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
 * Devolve o status local resultante, "divergente" se a resposta não é deste Pix, ou null se nada mudou.
 */
async function confirmarPelaWoovi(l: PixRegistro): Promise<string | null> {
  try {
    const cobranca = await consultarNaWoovi(l);
    if (cobranca === "divergente") return cobranca;
    if (cobranca === "inexistente") return (await cobrancaInexistente(l)) ? "cancelled" : null;
    if (cobranca.status === "ACTIVE") {
      await aplicarAtivoDaWoovi(l, cobranca);
      return "pending";
    }
    // o que vale é a resposta da Woovi: se a gravação local falhar, o webhook
    // ou a varredura de reconciliação aplicam depois — mas esta chamada já sabe
    // o estado real (ex.: pago) e não pode tratar a loja como "sem pendência"
    try {
      await aplicarRespostaDaWoovi(l.id, cobranca);
    } catch {
      // sem gravar, o estado local (plano, "Pix em dia") ainda não reflete o
      // pagamento: devolver "pago" liberaria a Stripe com o plano desatualizado.
      // Mantém pendente (os dois checkouts seguem bloqueados) até o webhook ou a
      // reconciliação aplicarem
      logger.error("[quest.billing] Woovi confirmou o Pix mas a gravação local falhou");
      return null;
    }
    return SITUACAO_DA_WOOVI[cobranca.status];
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
function dataDoPagamento(paidAt: string | undefined): { em: string; confirmada: boolean } {
  const em = paidAtValido(paidAt);
  if (em) return { em, confirmada: true };
  logger.error("[quest.billing] Pix pago sem data da Woovi: usando o horário do processamento");
  return { em: new Date().toISOString(), confirmada: false };
}

/** O aviso da Woovi só diz qual Pix conferir: a situação, o valor e a data saem da consulta. */
export async function applyWooviWebhook(aviso: {
  correlationID?: string;
  chargeID?: string;
}): Promise<{ applied: boolean; reason?: string; situacao?: SituacaoNaWoovi }> {
  const base = supabaseAdmin
    .from("pix_charges")
    .select("id, shop_id, correlation_id, amount_cents")
    .order("created_at", { ascending: true })
    .limit(1);
  const selector = aviso.correlationID
    ? base.eq("correlation_id", aviso.correlationID)
    : aviso.chargeID
      ? base.eq("gateway_charge_id", aviso.chargeID)
      : null;
  if (!selector) return { applied: false, reason: "missing_identifier" };
  const { data, error } = await selector;
  if (error) throw new Error("PIX_CHARGE_LOOKUP_FAILED");
  const pix = data[0];
  if (!pix) return { applied: false, reason: "unknown_charge" };
  const cobranca = await consultarNaWoovi(pix);
  if (cobranca === "inexistente") return { applied: false, reason: "inexistente_na_woovi" };
  if (cobranca === "divergente") return { applied: false, reason: "cobranca_divergente" };
  return { ...(await aplicarRespostaDaWoovi(pix.id, cobranca)), situacao: cobranca.status };
}

/** Aplica ao Pix a situação que a Woovi respondeu (consultarNaWoovi ou a lista de devoluções). */
async function aplicarRespostaDaWoovi(
  id: string,
  resposta: { status: SituacaoNaWoovi; paidAt?: string },
  opcoes: { semInvalidar?: boolean } = {},
): Promise<{ applied: boolean; reason?: string }> {
  const status = SITUACAO_DA_WOOVI[resposta.status];
  const { data: rows, error: lookupError } = await supabaseAdmin
    .from("pix_charges")
    .select(
      "id, status, shop_id, plan_code, paid_at, ativado_em, paid_at_confirmado, ativacao_resultado",
    )
    .eq("id", id)
    .limit(1);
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
        ativacao_resultado?: string | null;
      }
    | undefined;
  if (!existing) return { applied: false, reason: "unknown_charge" };
  if (status === "refunded" && existing.status === "refunded") {
    if (existing.ativacao_resultado === PIX_ESTORNADO)
      return { applied: false, reason: "no_change" };
    await encerrarPeriodoDoPix(existing);
    return { applied: true, reason: "estorno_retomado" };
  }
  if (existing.status === status) {
    // pago mas a ativação falhou antes: tenta de novo (idempotente por paid_at)
    // data provisória (relógio local) corrigida pela data real da Woovi ANTES
    // da ativação definitiva; depois de ativado, só registra a divergência
    const real = status === "paid" ? paidAtValido(resposta.paidAt) : null;
    if (real && !existing.paid_at_confirmado && real !== existing.paid_at) {
      if (!existing.ativado_em) {
        const { data: corrigiu, error: erroData } = await supabaseAdmin
          .from("pix_charges")
          .update({ paid_at: real, paid_at_confirmado: true })
          .eq("id", existing.id)
          .is("ativado_em", null)
          // só antes de qualquer ativação ser calculada: depois disso o plano
          // pode já ter sido gravado (e a marca ter falhado) — não recalcula
          .is("ativa_ate", null)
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
          })
          .eq("id", existing.id)
          .eq("ativacao_resultado", "conferir_manual")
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
        const { liberarMeio } = await import("@/lib/financeiro/billing/subscription-state.server");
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
        const { liberarMeio } = await import("@/lib/financeiro/billing/subscription-state.server");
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

  const pago = status === "paid" ? dataDoPagamento(resposta.paidAt) : null;
  const pagoEm = pago?.em ?? null;
  const { data: updatedCharge, error: chargeErr } = await supabaseAdmin
    .from("pix_charges")
    .update({
      status,
      updated_at: new Date().toISOString(),
      ...(pagoEm ? { paid_at: pagoEm, paid_at_confirmado: pago?.confirmada ?? false } : {}),
    })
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
        })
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
  if (status === "refunded") await encerrarPeriodoDoPix(existing);
  // o Pix saiu de "pendente" (pago, vencido, falhou, estornado): não há mais o
  // que pagar nele — desfaz a reserva do meio (dono = o próprio Pix)
  if (status !== "pending") {
    try {
      const { liberarMeio } = await import("@/lib/financeiro/billing/subscription-state.server");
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
async function ativarPixPago(c: PixDaLoja): Promise<void> {
  // dinheiro recebido sem plano: a plataforma fica sabendo na hora, e o aviso fecha quando a ativação sair. Todos os
  // caminhos (aviso da Woovi, rotina e nova cobrança) passam por aqui
  try {
    await comTravaDaLoja(c, (garantirTrava) => ativarPixPagoSemTrava(c, garantirTrava));
  } catch (e) {
    if (!outraAtivando(e)) {
      await avisarAPlataforma({
        kind: AVISO_PIX_SEM_PLANO,
        chave: c.id,
        severity: "critical",
        title: "Pix pago sem o plano ativado",
        message: `O pagamento está guardado e o sistema tenta ativar de novo sozinho. Se este aviso seguir aberto no dia seguinte, confira a cobrança ${c.id} do estabelecimento ${c.shop_id}.`,
        metadata: { cobranca: c.id },
      });
    }
    throw e;
  }
  await resolverAvisoDaPlataforma(AVISO_PIX_SEM_PLANO, c.id);
}

const AVISO_PIX_SEM_PLANO = "pix.pago_sem_plano";
const AVISO_PIX_A_CONFERIR = "pix.pago_a_conferir";
/** Resultados em que o dinheiro entrou e quem decide o destino é uma pessoa. */
const MOTIVOS_DA_CONFERENCIA: Record<string, string> = {
  duplicado_manual: "o plano já estava pago: avaliar a devolução",
  vencido_manual: "o período pago já tinha acabado",
  conferir_manual: "sem a data do pagamento, com o plano já coberto",
  plano_invalido_manual: "plano da cobrança não reconhecido",
};
const pedeConferencia = (resultado: string | null) =>
  !!resultado && resultado in MOTIVOS_DA_CONFERENCIA;

async function avisarConferenciaDoPix(
  c: { id: string; shop_id: string },
  resultado: string,
): Promise<void> {
  await avisarAPlataforma({
    kind: AVISO_PIX_A_CONFERIR,
    chave: c.id,
    severity: "critical",
    title: "Pix pago esperando conferência",
    message: `Um Pix foi pago e não virou plano: ${MOTIVOS_DA_CONFERENCIA[resultado]}. Cobrança ${c.id} do estabelecimento ${c.shop_id}.`,
    metadata: { cobranca: c.id },
  });
}

/**
 * Rede dos avisos do Pix: abre o de conferência que faltar (inclusive de cobrança antiga) e fecha o que já não vale
 * (ativado, devolvido ou conferido), mesmo que o fechamento na hora tenha falhado.
 */
const LOTE_DA_RETOMADA = 200;
const DIAS_DA_VARREDURA = 180;

async function conferirAvisosDoPix(limite: number): Promise<void> {
  if (Date.now() > limite) return;
  // um período, e não o histórico inteiro; aviso aberto é conferido qualquer que seja a idade
  const desde = new Date(Date.now() - DIAS_DA_VARREDURA * 86_400_000).toISOString();
  // todos, abertos e fechados: fechado à mão não reabre, e o que já tem aviso não é gravado de novo
  const avisosDoPix = () =>
    supabaseAdmin
      .from("platform_notifications")
      .select("id, kind, metadata, resolved_at")
      .in("kind", [AVISO_PIX_SEM_PLANO, AVISO_PIX_A_CONFERIR]);
  const comCobranca = (linhas: Array<{ kind: string; metadata: unknown }>) =>
    linhas.flatMap((a) => {
      const cobranca = (a.metadata as { cobranca?: string } | null)?.cobranca;
      return cobranca ? [{ kind: a.kind, cobranca }] : [];
    });
  const abertos = comCobranca(
    await todasAsPaginas((de, ate) =>
      avisosDoPix().is("resolved_at", null).order("id").range(de, ate),
    ),
  );
  // os já fechados do período também contam: fechado à mão não reabre
  const recentes = comCobranca(
    await todasAsPaginas((de, ate) =>
      avisosDoPix().gte("created_at", desde).order("id").range(de, ate),
    ),
  );
  const jaAvisadas = new Set(
    [...abertos, ...recentes].filter((a) => a.kind === AVISO_PIX_A_CONFERIR).map((a) => a.cobranca),
  );
  const manuais = await todasAsPaginas((de, ate) =>
    supabaseAdmin
      .from("pix_charges")
      .select("id, shop_id, ativacao_resultado")
      .eq("status", "paid")
      .in("ativacao_resultado", Object.keys(MOTIVOS_DA_CONFERENCIA))
      // sem data de pagamento (um dos casos de conferência) vale a da criação: fora do período, aviso fechado à mão reabriria
      .or(`paid_at.gte.${desde},and(paid_at.is.null,created_at.gte.${desde})`)
      .order("id")
      .range(de, ate),
  );
  // o tempo é o da rotina inteira; o que sobrar fica para a próxima, e o que já foi avisado não volta
  for (const c of manuais) {
    if (jaAvisadas.has(c.id)) continue;
    if (Date.now() > limite) return;
    await avisarConferenciaDoPix(c, c.ativacao_resultado as string);
  }

  // em lotes: a lista de ids vai no endereço do pedido
  for (let i = 0; i < abertos.length && Date.now() <= limite; i += 200) {
    const lote = abertos.slice(i, i + 200);
    const { data, error } = await supabaseAdmin
      .from("pix_charges")
      .select("id, status, ativado_em, ativacao_resultado")
      .in(
        "id",
        lote.map((a) => a.cobranca),
      );
    if (error) throw error;
    const porId = new Map((data ?? []).map((c) => [c.id, c]));
    for (const aviso of lote) {
      const c = porId.get(aviso.cobranca);
      if (!c) continue;
      const resolvido =
        c.status === "refunded" ||
        (aviso.kind === AVISO_PIX_SEM_PLANO
          ? !!c.ativado_em
          : !pedeConferencia(c.ativacao_resultado));
      if (resolvido) await resolverAvisoDaPlataforma(aviso.kind, aviso.cobranca);
    }
  }
}

/**
 * Nova tentativa dos Pix pagos sem o plano ativado. Devolve quantos seguem assim: os que falharam, os que outra execução
 * está ativando e os que não foram tentados (fora do lote, ou sem tempo). O tempo é conferido antes de ler.
 */
async function retomarPixPagos(limite: number): Promise<number> {
  const pagas = (colunas: string, opcoes?: { count: "exact"; head: true }) =>
    supabaseAdmin
      .from("pix_charges")
      .select(colunas, opcoes)
      .eq("status", "paid")
      .is("ativado_em", null);
  const { count, error } = await pagas("id", { count: "exact", head: true });
  if (error) throw new Error("PIX_RECONCILE_QUERY_FAILED", { cause: error });
  const total = count ?? 0;
  if (total === 0 || Date.now() > limite) return total;

  // começo sorteado: com mais pagos que o lote, nenhum fica sempre de fora
  const inicio = Math.floor(Math.random() * Math.max(1, total - LOTE_DA_RETOMADA + 1));
  const { data, error: erroLote } = await pagas("id, shop_id, plan_code, paid_at")
    .order("id")
    .range(inicio, inicio + LOTE_DA_RETOMADA - 1);
  if (erroLote) throw new Error("PIX_RECONCILE_QUERY_FAILED", { cause: erroLote });
  // ordem sorteada: quando o tempo acaba no meio, nenhum fica sempre para o fim
  const fila = ((data ?? []) as unknown as PixDaLoja[])
    .map((c) => ({ c, ordem: Math.random() }))
    .sort((a, b) => a.ordem - b.ordem);

  let ativadas = 0;
  for (const { c } of fila) {
    if (Date.now() > limite) break;
    try {
      await ativarPixPago(c);
      ativadas++;
    } catch {
      // com a trava de outra execução também: ela pode ter caído no meio, e só a ativação gravada prova que terminou
      logger.error("[quest.billing] ativação de Pix pago ainda pendente", { id: c.id });
    }
  }
  return total - ativadas;
}

/** Lê tudo, página por página: nenhum limite esconde o resto. */
async function todasAsPaginas<T>(
  pagina: (de: number, ate: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const tudo: T[] = [];
  for (let n = 0; ; n++) {
    const { data, error } = await pagina(n * 500, n * 500 + 499);
    if (error || !data) throw new Error("PIX_RECONCILE_QUERY_FAILED", { cause: error });
    tudo.push(...data);
    if (data.length < 500) return tudo;
  }
}
/** Outra execução está com a trava da loja: não vira aviso, mas segue pendente até a ativação ficar gravada. */
const outraAtivando = (e: unknown) =>
  e instanceof Error && e.message === "PIX_ATIVACAO_EM_ANDAMENTO";

async function comTravaDaLoja(
  c: { id: string; shop_id: string },
  fazer: (garantirTrava: () => Promise<void>) => Promise<void>,
): Promise<void> {
  // uma ativação por loja de cada vez (a decisão aplicado/duplicado depende do
  // plano que a anterior gravou)
  const dono = crypto.randomUUID();
  const { data: tomou, error: erroTrava } = await supabaseAdmin.rpc("brizu_tomar_ativacao_pix", {
    _shop_id: c.shop_id,
    _dono: dono,
  });
  if (erroTrava) throw new Error("PIX_STATUS_UNAVAILABLE");
  // outra ativação da loja em andamento: a próxima entrega (ou a varredura) refaz
  if (tomou !== true) throw new Error("PIX_ATIVACAO_EM_ANDAMENTO");
  // antes de cada escrita: confirma que a trava ainda é desta execução (e a
  // renova). Se outra a tomou (esta travou por mais que o prazo), para aqui.
  const garantirTrava = async () => {
    const { data: ainda, error: erroRenova } = await supabaseAdmin.rpc(
      "brizu_renovar_ativacao_pix",
      { _shop_id: c.shop_id, _dono: dono },
    );
    if (erroRenova) throw new Error("PIX_STATUS_UNAVAILABLE");
    if (ainda !== true) throw new Error("PIX_ATIVACAO_EM_ANDAMENTO");
  };
  try {
    await fazer(garantirTrava);
  } finally {
    const { error: erroSolta } = await supabaseAdmin.rpc("brizu_soltar_ativacao_pix", {
      _shop_id: c.shop_id,
      _dono: dono,
    });
    if (erroSolta)
      logger.error("[quest.billing] falha ao soltar a trava de ativação", { id: c.id });
  }
}

type PixDaLoja = { id: string; shop_id: string; plan_code: string; paid_at: string | null };

/** Marca do Pix devolvido cujo período já foi encerrado. */
const PIX_ESTORNADO = "estornado";
/** Resultados em que o Pix deu (ou já tinha dado) período ao plano. */
const PIX_QUE_CONCEDEU = ["aplicado", "ja_coberto"];

/** Sem resultado, mas com o vencimento calculado: o plano pode ter sido gravado antes de a marca falhar. */
const pixConcedeu = (p: { ativacao_resultado: string | null; ativa_ate: string | null }) =>
  p.ativacao_resultado ? PIX_QUE_CONCEDEU.includes(p.ativacao_resultado) : !!p.ativa_ate;

/**
 * O Pix foi devolvido por inteiro: o período que ele deu acaba agora. O vencimento é refeito só com os outros Pix
 * pagos; sem nenhum que cubra hoje, o acesso fica restrito. Plano pago no cartão ou concedido pela plataforma não muda.
 */
async function encerrarPeriodoDoPix(c: PixDaLoja): Promise<void> {
  // dinheiro devolvido: não há mais plano a ativar
  await resolverAvisoDaPlataforma(AVISO_PIX_SEM_PLANO, c.id);
  await comTravaDaLoja(c, async (garantirTrava) => {
    const { data: linha, error } = await supabaseAdmin
      .from("pix_charges")
      .select("status, ativacao_resultado, ativa_ate")
      .eq("id", c.id)
      .maybeSingle();
    if (error || !linha) throw new Error("PIX_STATUS_UNAVAILABLE");
    if (linha.status !== "refunded" || linha.ativacao_resultado === PIX_ESTORNADO) return;
    const concedeu = pixConcedeu(linha);
    const acessoCaiu = concedeu && (await recalcularPlanoPorPix(c.shop_id, garantirTrava));
    if (concedeu) {
      const { registrarPagamentoDesfeito } =
        await import("@/lib/financeiro/billing/aviso-pagamento-desfeito.server");
      await registrarPagamentoDesfeito({
        shopId: c.shop_id,
        assinatura: "pix",
        desfeito: { motivo: "pix_estornado", referencia: c.id },
        acessoCaiu,
      });
    }
    await garantirTrava();
    const { error: erroMarca } = await supabaseAdmin
      .from("pix_charges")
      .update({ ativacao_resultado: PIX_ESTORNADO })
      .eq("id", c.id)
      .eq("status", "refunded");
    if (erroMarca) throw new Error("PIX_CHARGE_UPDATE_FAILED");
  });
}

/** Refaz o plano com os Pix que seguem pagos. Devolve true se o estabelecimento ficou sem plano. */
async function recalcularPlanoPorPix(
  shopId: string,
  garantirTrava: () => Promise<void>,
): Promise<boolean> {
  const { data: pagos, error } = await supabaseAdmin
    .from("pix_charges")
    .select("id, plan_code, paid_at, ativa_ate, ativacao_resultado")
    .eq("shop_id", shopId)
    .eq("status", "paid")
    .not("paid_at", "is", null)
    .order("paid_at", { ascending: true });
  if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
  let fim = 0;
  let codigo: string | null = null;
  for (const p of pagos.filter(pixConcedeu)) {
    let ciclo: CicloVendido;
    try {
      ciclo = parsePlanCode(p.plan_code).cycle;
    } catch {
      continue;
    }
    const alvo = fimDoPeriodo(Date.parse(p.paid_at!), fim, ciclo);
    // o fim da concessão da plataforma volta a este valor (brizu_revogar_concessao): tem de ser o refeito
    if (Date.parse(p.ativa_ate ?? "") !== alvo) {
      await garantirTrava();
      const { error: erroFim } = await supabaseAdmin
        .from("pix_charges")
        .update({ ativa_ate: new Date(alvo).toISOString() })
        .eq("id", p.id);
      if (erroFim) throw new Error("PIX_CHARGE_UPDATE_FAILED");
    }
    if (alvo >= fim) {
      fim = alvo;
      codigo = p.plan_code;
    }
  }

  const loja = await lerPlanoDaLoja(shopId);
  // já encerrado por uma tentativa que caiu antes de marcar o Pix
  if (loja.origem === "woovi" && loja.status === "unpaid") return true;
  if (loja.origem !== "woovi" || !["active", "trialing", "past_due"].includes(loja.status ?? "")) {
    return false;
  }
  const cobre = fim > Date.now() && codigo !== null;
  // vencimento que não veio de Pix (ajuste da plataforma) nunca é esticado aqui
  if (cobre && loja.vence && Date.parse(loja.vence) <= fim) return false;
  await garantirTrava();
  const { data: atual, error: erroPlano } = await supabaseAdmin
    .from("shops")
    .select("plan, plan_cycle")
    .eq("id", shopId)
    .maybeSingle();
  if (erroPlano || !atual) throw new Error("PIX_STATUS_UNAVAILABLE");
  const { updateSubscriptionState, toBillingCycle } =
    await import("@/lib/financeiro/billing/subscription-state.server");
  const plano = cobre
    ? parsePlanCode(codigo!)
    : { tier: atual.plan, cycle: toBillingCycle(atual.plan_cycle) };
  const vencimento = new Date(cobre ? fim : Date.now()).toISOString();
  const r = await updateSubscriptionState({
    shopId,
    status: cobre ? "active" : "unpaid",
    plan: plano.tier,
    cycle: plano.cycle,
    gateway: "woovi",
    expiresAt: null,
    metadata: { source: "pix", motivo: "pix_estornado" },
    atomico: {
      inicioPeriodo: vencimento,
      fimPeriodo: vencimento,
      ...(loja.vence ? { esperado: { status: loja.status!, vencimento: loja.vence } } : {}),
    },
  });
  // o plano mudou entre a leitura e a escrita: a próxima entrega refaz com o estado novo
  if ("skipped" in r) throw new Error("PIX_ATIVACAO_EM_ANDAMENTO");
  return !cobre;
}

async function ativarPixPagoSemTrava(
  c: PixDaLoja,
  garantirTrava: () => Promise<void>,
): Promise<void> {
  // a cobrança foi lida antes da trava: se o Pix foi devolvido nesse meio-tempo, não concede nada
  const { data: agora, error: erroAgora } = await supabaseAdmin
    .from("pix_charges")
    .select("status")
    .eq("id", c.id)
    .maybeSingle();
  if (erroAgora) throw new Error("PIX_STATUS_UNAVAILABLE");
  if (agora?.status === "refunded") return;
  let plano: { tier: PlanTier; cycle: CicloVendido };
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
    await avisarConferenciaDoPix(c, "plano_invalido_manual");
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
  if (pedeConferencia(resultado)) await avisarConferenciaDoPix(c, resultado);
}

/** A data do pagamento veio da Woovi (e não do relógio local)? */
async function dataDoPagamentoConfirmada(id: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("pix_charges")
    .select("paid_at_confirmado")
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
    .from("brizu_marcos")
    .select("em")
    .eq("nome", "checkout_um_meio")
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
    .update({ ativado_em: new Date().toISOString(), ativacao_resultado: resultado })
    .eq("id", id)
    .is("ativado_em", null)
    .select("id");
  if (error) throw new Error("PIX_ATIVACAO_SEM_MARCA");
  if (!Array.isArray(marcou) || marcou.length !== 1) {
    // outra entrega pode ter marcado antes: confere
    const { data: linha, error: erroL } = await supabaseAdmin
      .from("pix_charges")
      .select("ativado_em")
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
    .eq("ativacao_resultado", "aplicado")
    .gte("paid_at", new Date(t - 2 * DIA_MS).toISOString())
    .lte("paid_at", new Date(t + 2 * DIA_MS).toISOString())
    .limit(1);
  if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
  return (data ?? []).length > 0;
}

/** Renovação por Pix só abre nos últimos dias do plano. */
const JANELA_RENOVACAO_MS = 7 * DIA_MS;

async function lerPlanoDaLoja(
  shopId: string,
): Promise<{ status: string | null; vence: string | null; origem: string | null }> {
  const { data, error } = await supabaseAdmin
    .from("shops")
    .select("plan_status, plan_expires_at, plan_origem")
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
 * Fim do período que um Pix dá. Renovação antecipada soma ao vencimento anterior; mas só quando ESTE pagamento
 * é a renovação dele (vencimento dentro da janela de renovação + validade do QR). Pix antigo retomado depois não
 * empilha sobre um plano renovado por outro pagamento — conta a partir do próprio pagamento (e não encurta nada).
 */
function fimDoPeriodo(pago: number, fimAnterior: number, ciclo: CicloVendido): number {
  const renova =
    fimAnterior > 0 && fimAnterior <= pago + JANELA_RENOVACAO_MS + DIA_MS + FOLGA_PIX_MS;
  return Math.max(pago, renova ? fimAnterior : 0) + DIAS_DO_CICLO[ciclo] * DIA_MS;
}

/**
 * Vencimento que este Pix dá ao plano: max(pagamento, vencimento atual do plano
 * por Pix) + dias do ciclo. Calculado UMA vez e gravado no Pix (ativa_ate):
 * qualquer repetição usa o mesmo valor.
 */
async function vencimentoDoPix(
  c: { id: string; shop_id: string; paid_at: string | null },
  ciclo: CicloVendido,
  garantirTrava: () => Promise<void>,
): Promise<string> {
  const ler = async () => {
    const { data, error } = await supabaseAdmin
      .from("pix_charges")
      .select("ativa_ate")
      .eq("id", c.id)
      .maybeSingle();
    if (error) throw new Error("PIX_STATUS_UNAVAILABLE");
    return (data as unknown as { ativa_ate: string | null } | null)?.ativa_ate ?? null;
  };
  const gravado = await ler();
  if (gravado) return gravado;
  const pago = c.paid_at ? Date.parse(c.paid_at) : Date.now();
  const loja = await lerPlanoDaLoja(c.shop_id);
  const fimAtual =
    loja.origem === "woovi" &&
    (loja.status === "active" || loja.status === "trialing") &&
    loja.vence
      ? Date.parse(loja.vence)
      : 0;
  const alvo = new Date(fimDoPeriodo(pago, fimAtual, ciclo)).toISOString();
  await garantirTrava();
  const { error } = await supabaseAdmin
    .from("pix_charges")
    .update({ ativa_ate: alvo })
    .eq("id", c.id)
    .is("ativa_ate", null);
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
  cycle: CicloVendido,
  ativaAte: string,
): Promise<void> {
  const planCode = codigoDoPlano(tier, cycle);
  const { updateSubscriptionState } =
    await import("@/lib/financeiro/billing/subscription-state.server");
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

type SituacaoDoEstorno = "total" | "parcial" | "em_andamento" | "nenhum";

/** O Banco Central aceita devolver um Pix por até 90 dias; a folga cobre o fim de semana e a hora do aviso. */
const DEVOLUCAO_DIAS = 95;
const ESTORNO_ORCAMENTO_MS = 30_000;
const ESTORNO_EM_PARALELO = 5;

/**
 * Pergunta à Woovi quanto deste Pix foi devolvido e, se foi tudo, encerra o período que ele deu. O aviso de estorno
 * traz a cobrança ainda como paga, então o valor devolvido só vale vindo desta consulta. Falha é erro, nunca estorno.
 */
export async function conferirEstornoDoPix(id: string): Promise<SituacaoDoEstorno> {
  const { data: pix, error } = await supabaseAdmin
    .from("pix_charges")
    .select("shop_id, correlation_id, amount_cents")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error("PIX_CHARGE_LOOKUP_FAILED");
  if (!pix) return "nenhum";
  const res = await fetch(`${enderecoNaWoovi(pix.correlation_id)}/refund`, {
    headers: { Authorization: wooviConfig().appId },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return "nenhum";
  if (!res.ok) throw new Error("PIX_ESTORNO_NAO_CONFERIDO");
  const corpo = (await res.json().catch(() => null)) as {
    refunds?: Array<{ status?: string; value?: number }>;
  } | null;
  if (!Array.isArray(corpo?.refunds)) throw new Error("PIX_ESTORNO_NAO_CONFERIDO");
  const soma = (situacoes: string[]) =>
    corpo
      .refunds!.filter((d) => situacoes.includes((d.status ?? "").toUpperCase()))
      .reduce((t, d) => t + (d.value ?? 0), 0);
  const devolvido = soma(["CONFIRMED"]);
  if (devolvido >= pix.amount_cents) {
    await aplicarRespostaDaWoovi(id, { status: "REFUNDED" });
    return "total";
  }
  if (devolvido + soma(["IN_PROCESSING", "PROCESSING"]) >= pix.amount_cents) return "em_andamento";
  if (devolvido <= 0) return "nenhum";
  const { registrarPixEmParte } =
    await import("@/lib/financeiro/billing/aviso-pagamento-desfeito.server");
  await registrarPixEmParte(pix.shop_id, id, { devolvido, pago: pix.amount_cents });
  return "parcial";
}

/** Conferência diária dos Pix que ainda podem ter sido devolvidos, para o aviso que se perdeu. */
export async function conferirEstornosDoPix(): Promise<{
  conferidos: number;
  estornados: number;
  falhas: number;
  pendentes: number;
}> {
  const r = { conferidos: 0, estornados: 0, falhas: 0, pendentes: 0 };
  const limite = Date.now() + ESTORNO_ORCAMENTO_MS;
  const desde = new Date(Date.now() - DEVOLUCAO_DIAS * DIA_MS).toISOString();
  // devolvido e já gravado, mas o processo caiu antes de encerrar o período
  const porEncerrar: PixDaLoja[] = [];
  for (let pagina = 0; ; pagina++) {
    const { data, error } = await supabaseAdmin
      .from("pix_charges")
      .select("id, shop_id, plan_code, paid_at")
      .eq("status", "refunded")
      .or(`ativacao_resultado.is.null,ativacao_resultado.neq.${PIX_ESTORNADO}`)
      .order("id")
      .range(pagina * 500, pagina * 500 + 499);
    if (error) throw new Error("PIX_RECONCILE_QUERY_FAILED");
    porEncerrar.push(...data);
    if (data.length < 500) break;
  }
  for (const p of porEncerrar) {
    if (Date.now() > limite) {
      r.pendentes++;
      continue;
    }
    try {
      await encerrarPeriodoDoPix(p);
      r.estornados++;
    } catch {
      r.falhas++;
      logger.error("[quest.billing] período do Pix devolvido não encerrado", { id: p.id });
    }
  }
  const pagos: Array<{ id: string }> = [];
  for (let pagina = 0; ; pagina++) {
    const { data, error } = await supabaseAdmin
      .from("pix_charges")
      .select("id")
      .eq("status", "paid")
      .gte("paid_at", desde)
      .order("id")
      .range(pagina * 500, pagina * 500 + 499);
    if (error) throw new Error("PIX_RECONCILE_QUERY_FAILED");
    pagos.push(...data);
    if (data.length < 500) break;
  }
  // ordem sorteada: quando não couber tudo no tempo, nenhum Pix fica sempre para o fim
  const fila = pagos
    .map((p) => ({ id: p.id, ordem: Math.random() }))
    .sort((a, b) => a.ordem - b.ordem);
  const trabalhar = async () => {
    for (let p = fila.pop(); p; p = fila.pop()) {
      if (Date.now() > limite) {
        r.pendentes++;
        continue;
      }
      try {
        r.conferidos++;
        if ((await conferirEstornoDoPix(p.id)) === "total") r.estornados++;
      } catch {
        r.falhas++;
        logger.error("[quest.billing] estorno de Pix não conferido", { id: p.id });
      }
    }
  };
  await Promise.all(Array.from({ length: ESTORNO_EM_PARALELO }, trabalhar));
  return r;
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
  /** QRs substituídos ainda marcados para invalidar na Woovi (podem ser pagos). */
  qrsPendentes: number;
  /** A invalidação nem rodou (leitura do banco falhou). */
  invalidacaoFalhou: boolean;
  /** Pix pagos que esta execução tentou ativar e não conseguiu. */
  semAtivar: number;
  /** A busca dos pagos sem ativação nem rodou. */
  retomadaFalhou: boolean;
}> {
  wooviConfig();
  // orçamento de tempo da rotina INTEIRA (invalidação, pendências e retomadas):
  // a rota de cron não pode estourar o tempo da plataforma; o que sobrar fica
  // para a próxima execução
  const limite = Date.now() + 80_000;
  // QR substituído que ainda pode ser pago na Woovi não é sucesso: a rota de
  // cron devolve isso ao chamador (PLANO-BRIZU R17.2) em vez de só logar
  let qrsPendentes = 0;
  let invalidacaoFalhou = false;
  try {
    qrsPendentes = await invalidarQrsSubstituidos();
  } catch {
    invalidacaoFalhou = true;
    logger.error("[quest.billing] invalidação de QRs substituídos não rodou");
  }

  // TODAS as pendências (sem janela de idade): uma pendência sem resposta final
  // bloqueia os dois meios da loja, então nunca pode sair da varredura. As mais
  // antigas primeiro; 404 encerra e libera, e o lote anda a cada execução.
  const { data: pending, error: pendingError } = await supabaseAdmin
    .from("pix_charges")
    .select("id, shop_id, br_code, created_at, correlation_id, amount_cents")
    .eq("status", "pending")
    .order("updated_at", { ascending: true })
    .limit(200);
  if (pendingError) throw new Error("PIX_RECONCILE_QUERY_FAILED");

  const rows = pending ?? [];

  let updated = 0;
  let failed = 0;
  for (const row of rows) {
    if (Date.now() + 2000 > limite) break;
    try {
      const cobranca = await consultarNaWoovi(row, limite);
      if (cobranca === "divergente") throw new Error("PIX_WOOVI_NAO_CONFERIDO");
      if (cobranca === "inexistente") {
        if (await cobrancaInexistente(row)) updated++;
        continue;
      }
      // ainda vale: vencimento e reserva pelo da Woovi (mesmo caminho da conferência)
      if (cobranca.status === "ACTIVE") await aplicarAtivoDaWoovi(row, cobranca);
      const applied = await aplicarRespostaDaWoovi(row.id, cobranca);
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

  // não derruba a varredura principal, mas o que não ativar vai na resposta
  let semAtivar = 0;
  let retomadaFalhou = false;
  try {
    // Pix pagos cuja ativação do plano falhou: retoma (idempotente por paid_at)
    semAtivar += await retomarPixPagos(limite);
    await conferirAvisosDoPix(limite);
  } catch (e) {
    retomadaFalhou = true;
    logger.error("[quest.billing] retomada de ativações de Pix não rodou", e);
  }
  return {
    checked: rows.length,
    updated,
    failed,
    qrsPendentes,
    invalidacaoFalhou,
    semAtivar,
    retomadaFalhou,
  };
}
