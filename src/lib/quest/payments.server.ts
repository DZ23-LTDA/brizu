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
  pedido?: { chave: string; requestedBy: string | null },
): Promise<{ status: "REFUNDED" | "REFUND_PENDING" }> {
  const found = await getPaymentRaw(paymentId);
  if (!found) throw new Error("PAYMENT_NOT_FOUND");
  const { transaction } = found;
  if (transaction.status !== "PAID" && transaction.status !== "PARTIALLY_REFUNDED") {
    throw new Error("PAYMENT_NOT_REFUNDABLE");
  }

  if (transaction.provider === "STRIPE") {
    if (!pedido?.chave) throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    return estornoStripe(paymentId, amountCents, pedido);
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

/* ----------------------- estorno Stripe (B11.5) ------------------------- */

/*
 * Estorno da cobrança do cliente final (cobrança de DESTINO na conta da
 * plataforma, B11.1). Ordem:
 *  1. RESERVA no banco (brizu_reservar_estorno), com a linha do pagamento
 *     travada: chave única por pedido, e a soma das reservas abertas + o já
 *     devolvido nunca passa do valor pago. O mesmo pedido devolve a mesma reserva.
 *  2. Stripe com idempotencyKey derivada da reserva: repetir nunca cria outro
 *     estorno. reverse_transfer devolve o repasse da subconta;
 *     refund_application_fee devolve a taxa (padrão: devolver).
 *  3. Aplica o estado devolvido (brizu_aplicar_estorno). refunded_cents só sobe
 *     quando a Stripe confirma, uma vez; o webhook refund.* concilia o resto.
 * Reserva que ficou sem resposta da Stripe é conciliada antes da próxima: pela
 * lista de estornos do PaymentIntent (metadata.brizu_estorno); se a Stripe não
 * tem o estorno depois de ESTORNO_SEM_RESPOSTA_MS, a reserva fecha e libera o saldo.
 */
const ESTORNO_SEM_RESPOSTA_MS = 10 * 60 * 1000;

type Reserva = { id: string; amount_cents: number; status: string; criado: boolean };

type RpcSemTipo = (
  nome: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;

/** As RPCs da B11.5 ainda não estão nos tipos gerados do Supabase. */
function rpc(nome: string, args: Record<string, unknown>) {
  return (supabaseAdmin.rpc as unknown as RpcSemTipo)(nome, args);
}

const ERROS_DA_RESERVA = new Set([
  "PAYMENT_NOT_FOUND",
  "PAYMENT_NOT_REFUNDABLE",
  "INVALID_REFUND_AMOUNT",
  "IDEMPOTENCY_KEY_REUSED",
  "IDEMPOTENCY_KEY_REQUIRED",
]);

async function reservarEstorno(
  paymentId: string,
  amountCents: number | undefined,
  chave: string,
  requestedBy: string | null,
): Promise<Reserva> {
  const { data, error } = await rpc("brizu_reservar_estorno", {
    _payment_id: paymentId,
    _amount_cents: amountCents ?? null,
    _chave: chave,
    _requested_by: requestedBy,
    _devolver_taxa: true,
  });
  if (error) {
    // erros de regra vêm com mensagem estável; o resto é falha transitória
    if (ERROS_DA_RESERVA.has(error.message)) throw new Error(error.message);
    throw new Error(`REFUND_RESERVE_FAILED:${error.message}`);
  }
  const linha = (Array.isArray(data) ? data[0] : data) as Reserva | undefined;
  if (!linha?.id) throw new Error("REFUND_RESERVE_FAILED:sem_linha");
  return linha;
}

/** Aplica o estado da Stripe na reserva. Devolve o status final da reserva. */
export async function aplicarEstadoDoEstorno(
  reservaId: string,
  estado: {
    stripeRefundId: string | null;
    status: string;
    amountCents: number | null;
    motivo?: string | null;
    /** PaymentIntent do estorno na Stripe; a RPC exige que seja o do pagamento. */
    paymentIntent: string | null;
  },
): Promise<string> {
  const { data, error } = await rpc("brizu_aplicar_estorno", {
    _refund_id: reservaId,
    _stripe_refund_id: estado.stripeRefundId,
    _stripe_status: estado.status,
    _amount_cents: estado.amountCents,
    _failure_reason: estado.motivo ?? null,
    _payment_intent: estado.paymentIntent,
  });
  if (error) throw new Error(`REFUND_APPLY_FAILED:${error.message}`);
  return String(data);
}

function estadoDoRefund(r: Stripe.Refund) {
  return {
    stripeRefundId: r.id,
    status: r.status ?? "pending",
    amountCents: r.amount,
    motivo: r.failure_reason ?? null,
    paymentIntent:
      typeof r.payment_intent === "string" ? r.payment_intent : (r.payment_intent?.id ?? null),
  };
}

/** Estornos que a Stripe tem para o PaymentIntent: pela reserva do Brizu (metadata) e os sem marca. */
async function listarEstornos(
  stripe: Stripe,
  paymentIntent: string,
): Promise<{ porReserva: Map<string, Stripe.Refund>; semMarca: Stripe.Refund[] }> {
  const porReserva = new Map<string, Stripe.Refund>();
  const semMarca: Stripe.Refund[] = [];
  for await (const r of stripe.refunds.list({ payment_intent: paymentIntent, limit: 100 })) {
    const local = r.metadata?.brizu_estorno;
    if (local) porReserva.set(local, r);
    else semMarca.push(r);
  }
  return { porReserva, semMarca };
}

async function estornosNaStripe(
  stripe: Stripe,
  paymentIntent: string,
): Promise<Map<string, Stripe.Refund>> {
  return (await listarEstornos(stripe, paymentIntent)).porReserva;
}

type ReservaAberta = {
  id: string;
  amount_cents: number;
  status: string;
  stripe_refund_id: string | null;
  created_at: string;
};

/**
 * Concilia reservas abertas do pagamento com o que a Stripe tem de fato.
 * Devolve as reservas SUSPEITAS (sem resposta e com estorno sem marca de mesmo
 * valor na Stripe): elas não podem voltar a chamar a Stripe.
 */
async function conciliarReservasAbertas(
  stripe: Stripe,
  paymentId: string,
  paymentIntent: string,
): Promise<Set<string>> {
  const suspeitas = new Set<string>();
  const { data, error } = await supabaseAdmin
    .from("customer_payment_refunds" as never)
    .select("id, amount_cents, status, stripe_refund_id, created_at")
    .eq("payment_id", paymentId)
    .in("status", ["RESERVED", "PENDING"]);
  if (error) throw new Error(`REFUND_READ_FAILED:${error.message}`);
  const abertas = (data ?? []) as unknown as ReservaAberta[];
  if (abertas.length === 0) return suspeitas;

  const { porReserva: naStripe, semMarca } = await listarEstornos(stripe, paymentIntent);
  for (const a of abertas) {
    let r = naStripe.get(a.id);
    if (!r && a.stripe_refund_id) {
      // já tem id na Stripe (sem a metadata na lista, ex.: editada): busca direto
      try {
        r = await stripe.refunds.retrieve(a.stripe_refund_id);
      } catch (e) {
        if ((e as { code?: string }).code !== "resource_missing") throw e;
        logger.error("[quest.payments] ALERTA: estorno da reserva não existe na Stripe", e, {
          paymentId,
          reserva: a.id,
          stripeRefundId: a.stripe_refund_id,
        });
        continue;
      }
    }
    if (r) {
      try {
        await aplicarEstadoDoEstorno(a.id, estadoDoRefund(r));
      } catch (e) {
        const msg = (e as Error).message ?? "";
        // divergência de REGRA numa reserva antiga não pode travar todo estorno
        // novo deste pagamento: fica aberta (o valor segue reservado) e vai para
        // conciliação manual; falha transitória sobe (503, tente de novo)
        if (!/REFUND_(AMOUNT|PAYMENT_INTENT|STRIPE_ID)_MISMATCH|REFUND_OVER_BALANCE/.test(msg)) {
          throw e;
        }
        logger.error("[quest.payments] ALERTA: reserva de estorno diverge da Stripe", e, {
          paymentId,
          reserva: a.id,
          stripeRefundId: r.id,
        });
      }
    } else if (
      a.status === "RESERVED" &&
      !a.stripe_refund_id &&
      Date.now() - Date.parse(a.created_at) > ESTORNO_SEM_RESPOSTA_MS
    ) {
      // Ausência na lista só prova algo se não houver estorno SEM a marca do Brizu
      // de mesmo valor criado depois da reserva (metadata apagada no painel): nesse
      // caso o dinheiro pode ter saído por esta reserva. Fica aberta, com alerta.
      const suspeito = semMarca.find(
        (x) =>
          x.amount === a.amount_cents &&
          x.status !== "failed" &&
          x.status !== "canceled" &&
          // criado no mesmo segundo da reserva ou depois (a Stripe grava em segundos)
          x.created >= Math.floor(Date.parse(a.created_at) / 1000),
      );
      if (suspeito) {
        logger.error(
          "[quest.payments] ALERTA: reserva sem resposta e estorno sem marca de mesmo valor",
          undefined,
          { paymentId, reserva: a.id, stripeRefundId: suspeito.id },
        );
        suspeitas.add(a.id);
        continue;
      }
      // a Stripe não tem este estorno e a chamada já não está em voo: libera o saldo
      await aplicarEstadoDoEstorno(a.id, {
        stripeRefundId: null,
        status: "nao_criado",
        amountCents: null,
        motivo: "nao_criado_na_stripe",
        paymentIntent: null,
      });
    }
  }
  return suspeitas;
}

function recusaDaStripe(e: unknown): boolean {
  const erro = e as { type?: string; statusCode?: number };
  // SÓ a recusa de negócio da Stripe (pedido inválido, 400) pode fechar a reserva,
  // e ainda depois de conferir a lista (ex.: "charge already refunded" não prova
  // que nada saiu). 401/403 (chave, permissão, configuração), 404, 402 e tipos
  // desconhecidos ficam abertos: corrigida a causa, o mesmo pedido conclui.
  return erro.type === "StripeInvalidRequestError" && erro.statusCode === 400;
}

async function estornoStripe(
  paymentId: string,
  amountCents: number | undefined,
  pedido: { chave: string; requestedBy: string | null },
): Promise<{ status: "REFUNDED" | "REFUND_PENDING" }> {
  const { data: linha, error } = await supabaseAdmin
    .from("customer_payments")
    .select("provider_payment_id")
    .eq("id", paymentId)
    .maybeSingle();
  if (error) throw new Error(`PAYMENT_READ_FAILED:${error.message}`);
  const paymentIntent = (linha as { provider_payment_id?: string | null } | null)
    ?.provider_payment_id;
  if (!paymentIntent || !/^pi_[A-Za-z0-9]+$/.test(paymentIntent)) {
    throw new Error("PAYMENT_NOT_REFUNDABLE");
  }
  const stripe = stripePlatform();

  // libera reservas antigas sem resposta antes de calcular o saldo
  const suspeitas = await conciliarReservasAbertas(stripe, paymentId, paymentIntent);

  // a chave do pedido vale só para ESTE pagamento
  const reserva = await reservarEstorno(
    paymentId,
    amountCents,
    `${paymentId}:${pedido.chave}`,
    pedido.requestedBy,
  );
  if (reserva.status === "SUCCEEDED") return { status: "REFUNDED" };
  if (reserva.status === "PENDING") return { status: "REFUND_PENDING" };
  if (reserva.status === "FAILED" || reserva.status === "CANCELED") {
    throw new Error("REFUND_FAILED");
  }
  if (suspeitas.has(reserva.id)) {
    // a Stripe pode já ter devolvido por esta reserva (estorno sem marca de mesmo
    // valor): repetir a chamada depois de a chave de idempotência expirar (24 h)
    // devolveria DE NOVO. Fica para conciliação manual.
    throw new Error("REFUND_RECONCILE_PENDING");
  }

  let refund: Stripe.Refund;
  try {
    refund = await stripe.refunds.create(
      {
        payment_intent: paymentIntent,
        amount: reserva.amount_cents,
        reverse_transfer: true,
        refund_application_fee: true,
        metadata: { brizu_estorno: reserva.id, brizu_pagamento: paymentId },
      },
      { idempotencyKey: `dz23_estorno_${reserva.id}` },
    );
  } catch (e) {
    if (recusaDaStripe(e)) {
      // a Stripe recusou o pedido: só fecha a reserva depois de CONFERIR que ela
      // não tem estorno desta reserva (a recusa sozinha não prova que nada saiu)
      let naStripe: Map<string, Stripe.Refund>;
      try {
        naStripe = await estornosNaStripe(stripe, paymentIntent);
      } catch {
        throw new Error("REFUND_PROVIDER_UNAVAILABLE");
      }
      const existente = naStripe.get(reserva.id);
      if (existente) {
        return resultadoDoEstorno(
          await aplicarComRetentativa(reserva.id, estadoDoRefund(existente), paymentId),
        );
      }
      await aplicarComRetentativa(
        reserva.id,
        {
          stripeRefundId: null,
          status: "nao_criado",
          amountCents: null,
          motivo: (e as Error).message?.slice(0, 300) ?? "recusado_pela_stripe",
          paymentIntent: null,
        },
        paymentId,
      );
      throw new Error("REFUND_REJECTED_BY_PROVIDER");
    }
    // resultado incerto: a reserva fica aberta; o mesmo pedido (ou o webhook) conclui
    logger.error("[quest.payments] estorno Stripe sem resposta; reserva aberta", e, {
      paymentId,
      reserva: reserva.id,
    });
    throw new Error("REFUND_PROVIDER_UNAVAILABLE");
  }

  return resultadoDoEstorno(
    await aplicarComRetentativa(reserva.id, estadoDoRefund(refund), paymentId),
  );
}

function resultadoDoEstorno(final: string): { status: "REFUNDED" | "REFUND_PENDING" } {
  if (final === "SUCCEEDED") return { status: "REFUNDED" };
  if (final === "FAILED" || final === "CANCELED") throw new Error("REFUND_FAILED");
  return { status: "REFUND_PENDING" };
}

/**
 * Depois de a Stripe responder, falhar a gravação NÃO pode virar erro definitivo:
 * o dinheiro pode já ter saído. Vira "tente de novo" (503 sem resposta gravada):
 * o mesmo pedido reencontra a mesma reserva e a Stripe devolve o mesmo estorno;
 * o webhook refund.* também concilia.
 */
async function aplicarComRetentativa(
  reservaId: string,
  estado: Parameters<typeof aplicarEstadoDoEstorno>[1],
  paymentId: string,
): Promise<string> {
  try {
    return await aplicarEstadoDoEstorno(reservaId, estado);
  } catch (e) {
    logger.error("[quest.payments] estorno respondido pela Stripe e não gravado", e, {
      paymentId,
      reserva: reservaId,
      stripeRefundId: estado.stripeRefundId,
    });
    throw new Error("REFUND_RECONCILE_PENDING");
  }
}

/**
 * Estorno automático da cobrança do cliente final, para rotinas do servidor
 * (ex.: B11.3, pago em agendamento cancelado). A chave da reserva vem do MOTIVO:
 * chamar de novo com o mesmo motivo devolve a MESMA reserva e o mesmo estorno,
 * nunca um segundo. Use um motivo estável por fato (ex.: `cancelamento:<agendamento>`).
 * `valorCentavos` ausente = o saldo ainda não devolvido.
 * Erros: os de `requestRefund` (PAYMENT_NOT_REFUNDABLE, INVALID_REFUND_AMOUNT,
 * REFUND_PROVIDER_UNAVAILABLE / REFUND_RECONCILE_PENDING = tente de novo depois, ...).
 */
export async function estornarPagamentoCliente(
  pagamentoId: string,
  valorCentavos: number | undefined,
  motivo: string,
): Promise<{ status: "REFUNDED" | "REFUND_PENDING" }> {
  const chave = `auto:${motivo}`;
  if (!motivo || chave.length > 200 || !/^[\w.:-]+$/.test(chave)) {
    throw new Error("IDEMPOTENCY_KEY_REQUIRED");
  }
  return requestRefund(pagamentoId, valorCentavos, { chave, requestedBy: null });
}

/**
 * Conciliação INDEPENDENTE de novo pedido (para a varredura periódica, B11.3):
 * percorre as reservas abertas (RESERVED/PENDING) com mais de um minuto e aplica
 * o estado atual da Stripe, pagamento a pagamento. PENDING nunca é liberado sem
 * prova: só muda com o estado que a Stripe devolver. Uma falha num pagamento não
 * impede os outros; devolve quantos foram conciliados e quantos falharam.
 */
export async function conciliarEstornosAbertos(
  limite = 50,
): Promise<{ conciliados: number; falhas: number }> {
  const corte = new Date(Date.now() - 60 * 1000).toISOString();
  // O limite vale para PAGAMENTOS distintos: cada leitura exclui os já vistos,
  // então um pagamento com muitas reservas não ocupa a passada inteira.
  const pagamentos: string[] = [];
  for (let rodada = 0; rodada < 10 && pagamentos.length < limite; rodada += 1) {
    let consulta = supabaseAdmin
      .from("customer_payment_refunds" as never)
      .select("payment_id")
      .in("status", ["RESERVED", "PENDING"])
      .lt("updated_at", corte);
    if (pagamentos.length > 0) {
      consulta = consulta.not("payment_id", "in", `(${pagamentos.join(",")})`);
    }
    const { data, error } = await consulta
      .order("updated_at", { ascending: true })
      .limit(limite * 5);
    if (error) throw new Error(`REFUND_READ_FAILED:${error.message}`);
    const linhas = (data ?? []) as unknown as { payment_id: string }[];
    if (linhas.length === 0) break;
    for (const l of linhas) {
      if (pagamentos.length >= limite) break;
      if (!pagamentos.includes(l.payment_id)) pagamentos.push(l.payment_id);
    }
  }
  if (pagamentos.length === 0) return { conciliados: 0, falhas: 0 };

  const stripe = stripePlatform();
  let conciliados = 0;
  let falhas = 0;
  for (const paymentId of pagamentos) {
    try {
      const { data: linha, error: erroLinha } = await supabaseAdmin
        .from("customer_payments")
        .select("provider_payment_id")
        .eq("id", paymentId)
        .maybeSingle();
      if (erroLinha) throw new Error(`PAYMENT_READ_FAILED:${erroLinha.message}`);
      const pi = (linha as { provider_payment_id?: string | null } | null)?.provider_payment_id;
      if (!pi || !/^pi_[A-Za-z0-9]+$/.test(pi)) {
        logger.error("[quest.payments] ALERTA: reserva de estorno sem PaymentIntent", undefined, {
          paymentId,
        });
        falhas += 1;
        await adiarReservas(paymentId);
        continue;
      }
      await conciliarReservasAbertas(stripe, paymentId, pi);
      conciliados += 1;
      // o que segue aberto (ex.: PENDING na Stripe) vai para o fim da fila: a
      // passada seguinte visita os outros pagamentos antes de voltar a este
      await adiarReservas(paymentId);
    } catch (e) {
      falhas += 1;
      logger.error("[quest.payments] conciliação de estornos falhou", e, { paymentId });
      await adiarReservas(paymentId);
    }
  }
  return { conciliados, falhas };
}

/**
 * Manda as reservas abertas do pagamento para o fim da fila (updated_at = agora):
 * um pagamento com divergência permanente não pode prender a cabeça da varredura.
 */
async function adiarReservas(paymentId: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("customer_payment_refunds" as never)
    .update({ updated_at: new Date().toISOString() } as never)
    .eq("payment_id", paymentId)
    .in("status", ["RESERVED", "PENDING"]);
  if (error) {
    logger.error("[quest.payments] reserva de estorno não adiada", error, { paymentId });
  }
}

/**
 * Cliente da Stripe da PLATAFORMA, o mesmo que cria as subcontas Connect e os
 * estornos. A cobrança do cliente final (B11.4) usa este, para a sessão nascer na
 * mesma conta que recebe os webhooks e estorna.
 */
export function clienteStripeDaPlataforma(): Stripe {
  return stripePlatform();
}
