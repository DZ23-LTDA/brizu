/**
 * QUEST — Payments Core (frontend congelado ad517db7, PAYMENTS §3–§7).
 *
 * Stripe Connect (connected account Express por tenant, com cartão e Pix).
 * A Woovi saiu dos recebimentos em 2026-11-27: só Stripe. Recebimentos de
 * CLIENTE FINAL ficam em customer_payments e são completamente separados do
 * SaaS billing (stripe_subscriptions/pix_charges).
 *
 * Autoridade do servidor (§4/§5/§6): connected account, destino, platform
 * fee, moeda, valor e status NUNCA são decididos pelo browser.
 * Sem credenciais reais: tudo falha fechado com NOT_CONFIGURED.
 */
import { STRIPE_API_VERSION, ambienteStripe } from "@/lib/stripe.server";
import Stripe from "stripe";
import { logger } from "@/lib/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Schema pós-215 (migrations 216/217) ainda não está nos tipos gerados do
// Supabase. O contrato de colunas é garantido pelas migrations + rehearsal.

import type {
  PaymentTransaction,
  TenantPaymentSettings,
} from "@/lib/contracts/payments-core.contract";
import { notConfigured } from "@/lib/quest/auth-api.server";

/* ------------------------------ plataforma ------------------------------ */

/** §6: platform fee determinado pelo servidor. Suporta percentage | fixed |
 * percentage+fixed | zero. Nenhum valor comercial hardcodado. */
export type PlatformFeeConfig =
  | { type: "NONE" }
  | { type: "PERCENTAGE"; percentage: number }
  | { type: "FIXED"; fixedCents: number }
  | { type: "PERCENTAGE_FIXED"; percentage: number; fixedCents: number };

export function platformFeeConfig(): PlatformFeeConfig {
  const mode = (process.env["PLATFORM_FEE_MODE"] ?? "NONE").toUpperCase();
  const percentage = Number(process.env["PLATFORM_FEE_PERCENTAGE"] ?? "0");
  const fixedCents = Number(process.env["PLATFORM_FEE_FIXED_CENTS"] ?? "0");
  if (mode === "PERCENTAGE" && percentage > 0) return { type: "PERCENTAGE", percentage };
  if (mode === "FIXED" && fixedCents > 0) return { type: "FIXED", fixedCents };
  if (mode === "PERCENTAGE_FIXED" && (percentage > 0 || fixedCents > 0)) {
    return { type: "PERCENTAGE_FIXED", percentage, fixedCents };
  }
  return { type: "NONE" };
}

export function computePlatformFeeCents(amountCents: number, fee: PlatformFeeConfig): number {
  switch (fee.type) {
    case "PERCENTAGE":
      return Math.round((amountCents * fee.percentage) / 100);
    case "FIXED":
      return Math.min(fee.fixedCents, amountCents);
    case "PERCENTAGE_FIXED":
      return Math.min(
        amountCents,
        Math.round((amountCents * fee.percentage) / 100) + fee.fixedCents,
      );
    default:
      return 0;
  }
}

/* ------------------------------ settings -------------------------------- */

interface AccountRow {
  shop_id: string;
  stripe_connected_account_id: string | null;
  stripe_status: string;
  card_enabled: boolean;
  pix_enabled: boolean;
  pay_at_venue_enabled: boolean;
  policy_type: string;
  deposit_type: string | null;
  deposit_value: number | null;
}

async function getAccountRow(shopId: string): Promise<AccountRow | null> {
  const { data, error } = await supabaseAdmin
    .from("tenant_payment_accounts")
    .select("*")
    .eq("shop_id", shopId)
    .maybeSingle();
  /*
   * Falha de leitura NÃO é "loja sem conta": tratada como ausência, o onboarding
   * criaria uma SEGUNDA conta na Stripe (órfã quando o banco voltasse) e a tela
   * diria "Não conectada" para uma conta ativa. Vira 5xx.
   */
  if (error) throw new Error(`PAYMENT_ACCOUNT_READ_FAILED:${error.message}`);
  return (data as AccountRow | null) ?? null;
}

export async function getPaymentSettings(shopId: string): Promise<TenantPaymentSettings> {
  const row = await getAccountRow(shopId);
  return {
    shopId,
    stripeStatus: (row?.stripe_status ?? "NOT_CONNECTED") as TenantPaymentSettings["stripeStatus"],
    cardEnabled: row?.card_enabled ?? true,
    pixEnabled: row?.pix_enabled ?? true,
    payAtVenueEnabled: row?.pay_at_venue_enabled ?? false,
    policyType: (row?.policy_type ?? "NONE") as TenantPaymentSettings["policyType"],
    depositType: (row?.deposit_type ?? null) as TenantPaymentSettings["depositType"],
    depositValue: row?.deposit_value ?? null,
  };
}

export async function updatePaymentSettings(
  shopId: string,
  patch: Partial<Omit<TenantPaymentSettings, "shopId" | "stripeStatus">>,
): Promise<TenantPaymentSettings> {
  // Status de provedor NUNCA é alterável pelo browser (§4/§5).
  const clean: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.cardEnabled !== undefined) clean.card_enabled = patch.cardEnabled;
  if (patch.pixEnabled !== undefined) clean.pix_enabled = patch.pixEnabled;
  if (patch.payAtVenueEnabled !== undefined) clean.pay_at_venue_enabled = patch.payAtVenueEnabled;
  if (patch.policyType !== undefined) clean.policy_type = patch.policyType;
  if (patch.depositType !== undefined) clean.deposit_type = patch.depositType;
  if (patch.depositValue !== undefined) clean.deposit_value = patch.depositValue;
  const { error } = await supabaseAdmin
    .from("tenant_payment_accounts")
    .upsert({ shop_id: shopId, ...clean }, { onConflict: "shop_id" });
  if (error) throw new Error(`PAYMENT_SETTINGS_UPDATE_FAILED:${error.message}`);
  return getPaymentSettings(shopId);
}

/* --------------------------- Stripe Connect ----------------------------- */

function stripePlatform(): Stripe {
  const key =
    process.env["STRIPE_SECRET_KEY"]?.trim() ||
    // mesmo ambiente do checkout e do billing (antes: STRIPE_ENV ausente = sandbox
    // aqui, mas live lá quando havia chave de produção)
    (ambienteStripe() === "live"
      ? process.env["STRIPE_LIVE_API_KEY"]?.trim()
      : process.env["STRIPE_SANDBOX_API_KEY"]?.trim());
  if (!key) throw notConfigured("stripe_connect_key_missing");
  return new Stripe(key, { apiVersion: STRIPE_API_VERSION });
}

/** Deriva o status canônico do contrato a partir do account Stripe. */
export function mapStripeAccountStatus(account: {
  charges_enabled?: boolean;
  payouts_enabled?: boolean;
  details_submitted?: boolean;
  requirements?: { currently_due?: unknown[]; pending_verification?: unknown[] } | null;
  disabled?: boolean;
}): TenantPaymentSettings["stripeStatus"] {
  if (account.disabled) return "DISABLED";
  if (account.charges_enabled && account.payouts_enabled) return "ACTIVE";
  const due = account.requirements?.currently_due ?? [];
  if (!account.details_submitted) return "ONBOARDING_PENDING";
  if (Array.isArray(due) && due.length > 0) return "REQUIREMENTS_DUE";
  return "UNDER_REVIEW";
}

/**
 * Base pública do app.
 *
 * `PUBLIC_APP_HOST` vale `brizu.com.br` neste ambiente — HOST CRU, sem
 * esquema. Usá-lo direto produzia `refresh_url: "brizu.com.br/..."`,
 * que a Stripe recusa com "Invalid URL": o onboarding do Connect falhava com
 * 500 e a causa não aparecia em lugar nenhum. Prefere as variáveis que já
 * trazem esquema e normaliza o resto.
 */
function appBase(): string {
  const raw =
    process.env["PUBLIC_SITE_URL"]?.trim() ||
    process.env["PUBLIC_APP_URL"]?.trim() ||
    process.env["PUBLIC_APP_HOST"]?.trim() ||
    "https://brizu.com.br";
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw.replace(/^\/+/, "")}`;
  return withScheme.replace(/\/+$/, "");
}

/** A Stripe recusa requisições concorrentes que compartilham a mesma chave de idempotência. */
function isConcurrentIdempotency(e: unknown): boolean {
  const err = e as { type?: string; code?: string; message?: string; statusCode?: number };
  const msg = `${err?.code ?? ""} ${err?.message ?? ""}`;
  return (
    err?.type === "idempotency_error" ||
    err?.statusCode === 409 ||
    /concurrent|in progress|currently being used/i.test(msg)
  );
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * EXACTLY_ONE_CONNECTED_ACCOUNT.
 *
 * O caminho ingênuo é check-then-act, e ele NÃO é atômico: duas requisições
 * simultâneas de onboarding leem "sem conta", criam DUAS contas na Stripe e a
 * segunda sobrescreve a primeira no banco — deixando uma conta órfã em produção
 * que ninguém mais alcança. Esta versão não tinha nem chave de idempotência.
 *
 * A garantia é dupla:
 *  1. PROVEDOR — `idempotencyKey` estável por loja faz a Stripe devolver a MESMA
 *     conta. Se as duas chegarem juntas, a Stripe recusa uma por idempotência
 *     concorrente; nesse caso esperamos e relemos em vez de propagar o erro.
 *  2. BANCO — gravação CONDICIONAL (`WHERE stripe_connected_account_id IS NULL`):
 *     um único UPDATE encontra a linha e quem perde passa a usar o id do vencedor.
 */
async function acquireStripeAccountId(
  stripe: Stripe,
  shopId: string,
  shopName: string,
): Promise<string> {
  const existing = await getAccountRow(shopId);
  if (existing?.stripe_connected_account_id) return existing.stripe_connected_account_id;

  const idempotencyKey = `dz23_acct_${shopId}`;
  let account: Stripe.Account | null = null;

  for (let attempt = 0; attempt < 3 && !account; attempt += 1) {
    try {
      account = await stripe.accounts.create(
        {
          type: "express",
          country: "BR",
          capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
          business_profile: { name: shopName.slice(0, 120) },
          metadata: { dz23_shop_id: shopId, dz23_brand: "DZ23_BARBER" },
        },
        { idempotencyKey },
      );
    } catch (e) {
      if (isConcurrentIdempotency(e)) {
        await sleep(400 * (attempt + 1));
        const row = await getAccountRow(shopId);
        if (row?.stripe_connected_account_id) return row.stripe_connected_account_id;
        continue;
      }
      const msg = e instanceof Error ? e.message : String(e);
      if (/signed up for Connect|Connect.*sign|not.*enabled.*connect/i.test(msg)) {
        throw notConfigured(
          "O Stripe Connect ainda não está habilitado na conta da plataforma. Conclua o cadastro do Connect no painel do Stripe (dashboard.stripe.com/connect) e tente de novo.",
        );
      }
      throw notConfigured(`Stripe recusou a criação da conta de recebimentos: ${msg}`);
    }
  }

  if (!account) {
    const row = await getAccountRow(shopId);
    if (row?.stripe_connected_account_id) return row.stripe_connected_account_id;
    throw notConfigured("stripe_account_creation_contended");
  }

  const seeded = await supabaseAdmin
    .from("tenant_payment_accounts")
    .upsert({ shop_id: shopId }, { onConflict: "shop_id", ignoreDuplicates: true });
  if (seeded.error) {
    logger.error("[quest.payments] tenant_payment_accounts seed failed", seeded.error);
    throw new Error(`STRIPE_ACCOUNT_PERSIST_FAILED:${seeded.error.message}`);
  }

  const claimed = await supabaseAdmin
    .from("tenant_payment_accounts")
    .update({
      stripe_connected_account_id: account.id,
      stripe_status: "ONBOARDING_PENDING",
      updated_at: new Date().toISOString(),
    })
    .eq("shop_id", shopId)
    .is("stripe_connected_account_id", null)
    .select("stripe_connected_account_id");
  if (claimed.error) {
    // A conta existe na Stripe mas não foi gravada: falhar alto é melhor que
    // devolver link para uma conta que o sistema esqueceu.
    logger.error("[quest.payments] stripe account persist failed", claimed.error, {
      shopId,
      accountId: account.id,
    });
    throw new Error(`STRIPE_ACCOUNT_PERSIST_FAILED:${claimed.error.message}`);
  }
  if ((claimed.data ?? []).length > 0) return account.id;

  const winner = await getAccountRow(shopId);
  if (winner?.stripe_connected_account_id) {
    if (winner.stripe_connected_account_id !== account.id) {
      logger.warn("[quest.payments] corrida no onboarding resolvida pelo id já gravado", {
        shopId,
        gravado: winner.stripe_connected_account_id,
        descartado: account.id,
      });
    }
    return winner.stripe_connected_account_id;
  }
  throw new Error("STRIPE_ACCOUNT_PERSIST_FAILED:linha sumiu depois do upsert");
}

/**
 * Pix na conta Express da loja.
 *
 * A doc da Stripe (docs.stripe.com/payments/pix, seção Connect) diz que conta
 * com o Express Dashboard precisa da capacidade `pix_payments` pedida pela
 * plataforma. O pedido NÃO vai no `accounts.create`, por dois motivos:
 *  1. o create usa `idempotencyKey` estável por loja, e a Stripe recusa a mesma
 *     chave com parâmetros diferentes; mudar o corpo quebraria a repetição de
 *     quem já tentou antes;
 *  2. se a Stripe recusar o Pix (plataforma sem Pix liberado), o create inteiro
 *     falharia e a loja ficaria sem cartão também.
 * Aqui o pedido vale para conta nova e para conta antiga (criada antes do Pix),
 * e não bloqueia: sem Pix, a loja segue recebendo por cartão.
 */
export async function requestPixCapability(
  stripe: Stripe,
  accountId: string,
  shopId: string,
): Promise<"requested" | "already" | "failed"> {
  try {
    const account = await stripe.accounts.retrieve(accountId);
    const atual = account.capabilities?.pix_payments;
    // active = liberado; pending = em análise na Stripe. Pedir de novo não muda nada.
    if (atual === "active" || atual === "pending") return "already";
    await stripe.accounts.update(accountId, {
      capabilities: { pix_payments: { requested: true } },
    });
    return "requested";
  } catch (e) {
    logger.warn("[quest.payments] pedido da capacidade Pix falhou; a loja segue só com cartão", {
      shopId,
      accountId,
      erro: e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300),
    });
    return "failed";
  }
}

/** POST /payments/stripe/onboarding — cria/retoma connected account do tenant. */
export async function stripeConnectOnboarding(
  shopId: string,
  shopName: string,
): Promise<{ url: string }> {
  const stripe = stripePlatform();
  const accountId = await acquireStripeAccountId(stripe, shopId, shopName);
  await requestPixCapability(stripe, accountId, shopId);

  /*
   * Conta que já concluiu o cadastro e não tem pendência: o link de onboarding
   * não serve para manter os dados. Conta Express mantém dados e banco no
   * Express Dashboard (docs.stripe.com/connect/integrate-express-dashboard),
   * aberto por login link. A decisão usa o estado CONFIRMADO na Stripe, não o
   * status gravado no banco (que só o webhook atualiza).
   */
  const conta = await stripe.accounts.retrieve(accountId);
  const pendencias = conta.requirements?.currently_due ?? [];
  if (conta.details_submitted && pendencias.length === 0) {
    const login = await stripe.accounts.createLoginLink(accountId);
    return { url: login.url };
  }

  const base = appBase();
  const link = await stripe.accountLinks.create({
    account: accountId,
    refresh_url: `${base}/admin/configuracoes/recebimentos?stripe=refresh`,
    return_url: `${base}/admin/configuracoes/recebimentos?stripe=return`,
    type: "account_onboarding",
  });
  return { url: link.url };
}

/** account.updated → status canônico; chamado somente por webhook assinado. */
export async function applyStripeAccountUpdate(
  accountId: string,
  account: Parameters<typeof mapStripeAccountStatus>[0],
): Promise<void> {
  const status = mapStripeAccountStatus(account);
  const { error } = await supabaseAdmin
    .from("tenant_payment_accounts")
    .update({
      stripe_status: status,
      stripe_details_submitted_at: account.details_submitted ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    })
    .eq("stripe_connected_account_id", accountId);
  if (error) logger.error("[quest.payments] applyStripeAccountUpdate failed", error);
}

/* ------------------------- transações (cliente final) ------------------- */

function toTransaction(row: Record<string, unknown>): PaymentTransaction {
  return {
    id: row.id as string,
    shopId: row.shop_id as string,
    appointmentId: (row.appointment_id as string | null) ?? null,
    customerId: (row.client_id as string | null) ?? "",
    customerName: (row.customer_name as string) ?? "",
    serviceName: (row.service_name as string) ?? "",
    amountCents: row.amount_cents as number,
    method: row.method as PaymentTransaction["method"],
    status: row.status as PaymentTransaction["status"],
    provider: row.provider as PaymentTransaction["provider"],
    createdAt: row.created_at as string,
    depositAmountCents: (row.deposit_amount_cents as number | null) ?? undefined,
    balanceAmountCents:
      typeof row.amount_cents === "number" && typeof row.deposit_amount_cents === "number"
        ? row.amount_cents - row.deposit_amount_cents
        : undefined,
  };
}

export async function listPayments(
  shopId: string,
  filters: { from?: string; to?: string },
): Promise<PaymentTransaction[]> {
  let query = supabaseAdmin
    .from("customer_payments")
    .select("*")
    .eq("shop_id", shopId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (filters.from) query = query.gte("created_at", filters.from);
  if (filters.to) query = query.lte("created_at", filters.to);
  const { data, error } = await query;
  // Erro de leitura não pode virar "nenhum recebimento" com 200.
  if (error) throw new Error(`PAYMENT_LIST_READ_FAILED:${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map(toTransaction);
}

/** Retorna { row, transaction } — autorização é decidida pelo CHAMADOR (dono). */
export async function getPaymentRaw(
  paymentId: string,
): Promise<{ shopId: string; transaction: PaymentTransaction } | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(paymentId))
    return null;
  const { data, error } = await supabaseAdmin
    .from("customer_payments")
    .select("*")
    .eq("id", paymentId)
    .maybeSingle();
  // Falha de leitura NÃO é "pagamento inexistente" (404): vira 5xx, para o dono
  // não concluir que o recebimento sumiu.
  if (error) throw new Error(`PAYMENT_READ_FAILED:${error.message}`);
  if (!data) return null;
  const row = data as Record<string, unknown>;
  return { shopId: row.shop_id as string, transaction: toTransaction(row) };
}

/** POST /payments/:paymentId/refund — backend decide provider/conta destino. */
export async function requestRefund(
  paymentId: string,
  amountCents: number | undefined,
): Promise<{ status: "REFUNDED" }> {
  const found = await getPaymentRaw(paymentId);
  if (!found) throw new Error("PAYMENT_NOT_FOUND");
  const { transaction } = found;
  if (transaction.status !== "PAID" && transaction.status !== "PARTIALLY_REFUNDED") {
    throw new Error("PAYMENT_NOT_REFUNDABLE");
  }

  if (transaction.provider === "STRIPE") {
    /*
     * Estorno Stripe RECUSADO até existir a cobrança de cliente final pela conta
     * Connect (frente própria, com plano aprovado). Hoje nenhum código grava
     * pagamento STRIPE em customer_payments, e um estorno correto exige o que
     * este módulo não tem: reservar a tentativa ANTES de chamar a Stripe (dois
     * pedidos de valores diferentes devolveriam os dois e o livro registraria
     * um) e conciliar estornos pendentes pelo webhook `refund.*` (pendente que
     * falha depois não pode ter consumido o saldo). A versão antiga ainda
     * mandava o UUID interno como PaymentIntent. Fechado até lá.
     */
    throw new Error("REFUND_STRIPE_NOT_AVAILABLE");
  }
  if (transaction.provider !== "LOCAL") {
    /*
     * Qualquer outro provedor (a Woovi saiu dos recebimentos em 2026-11-27) NÃO
     * tem integração de estorno. Antes a linha WOOVI era marcada como estorno
     * pendente sem nada ter sido pedido a ninguém, e cair no ramo LOCAL a marcaria
     * como devolvida. Recusar: devolução fora daqui, feita à mão.
     */
    throw new Error("PAYMENT_PROVIDER_NOT_SUPPORTED");
  }

  /*
   * LOCAL: devolução registrada pelo estabelecimento, sem gateway. O limite é o
   * SALDO não devolvido, não o valor cheio, e a gravação é condicional ao saldo
   * lido: dois registros simultâneos não somam por cima um do outro.
   */
  const ledger = await readRefundLedger(paymentId);
  if (!ledger) throw new Error("PAYMENT_NOT_FOUND");
  const saldo = ledger.amountCents - ledger.refundedCents;
  if (saldo <= 0) throw new Error("PAYMENT_NOT_REFUNDABLE");
  const refundCents = amountCents ?? saldo;
  if (!Number.isInteger(refundCents) || refundCents <= 0 || refundCents > saldo) {
    throw new Error("INVALID_REFUND_AMOUNT");
  }
  await markRefund(paymentId, ledger, refundCents);
  return { status: "REFUNDED" };
}

type RefundLedger = {
  amountCents: number;
  refundedCents: number;
};

async function readRefundLedger(paymentId: string): Promise<RefundLedger | null> {
  const { data, error } = await supabaseAdmin
    .from("customer_payments")
    .select("amount_cents, refunded_cents")
    .eq("id", paymentId)
    .maybeSingle();
  // Falha de leitura NÃO é "pagamento inexistente": o operador concluiria que o
  // recebimento sumiu.
  if (error) throw new Error(`REFUND_LEDGER_READ_FAILED:${error.message}`);
  if (!data) return null;
  // refunded_cents é NOT NULL DEFAULT 0 no schema; o ?? 0 é só defesa.
  const row = data as { amount_cents: number; refunded_cents: number | null };
  return { amountCents: row.amount_cents, refundedCents: row.refunded_cents ?? 0 };
}

async function markRefund(
  paymentId: string,
  lido: RefundLedger,
  refundCents: number,
): Promise<void> {
  const total = lido.refundedCents + refundCents;
  const finalStatus = total >= lido.amountCents ? "REFUNDED" : "PARTIALLY_REFUNDED";
  // Gravação CONDICIONAL ao saldo lido: quem perde a corrida falha alto.
  const { data, error } = await supabaseAdmin
    .from("customer_payments")
    .update({ refunded_cents: total, status: finalStatus, updated_at: new Date().toISOString() })
    .eq("id", paymentId)
    .eq("refunded_cents", lido.refundedCents)
    .select("id");
  if (error) {
    logger.error("[quest.payments] markRefund failed", error, { paymentId, refundCents });
    throw new Error(`REFUND_PERSIST_FAILED:${error.message}`);
  }
  if (!data || (data as unknown[]).length === 0) {
    logger.error("[quest.payments] markRefund perdeu a corrida: saldo mudou no meio", undefined, {
      paymentId,
      refundCents,
      refundedLido: lido.refundedCents,
    });
    throw new Error("REFUND_PERSIST_FAILED:concurrent_refund");
  }
}
