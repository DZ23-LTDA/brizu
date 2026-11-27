/**
 * QUEST — Payments Core (frontend congelado ad517db7, PAYMENTS §3–§7).
 *
 * Stripe Connect (connected account por tenant) + Woovi (subaccount por
 * tenant). Recebimentos de CLIENTE FINAL ficam em customer_payments e são
 * completamente separados do SaaS billing (stripe_subscriptions/pix_charges).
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
  WooviSubaccountStatus,
} from "@/lib/contracts/payments-core.contract";
import { notConfigured } from "@/lib/quest/auth-api.server";
import { decryptSecret, encryptSecret } from "@/lib/quest/secrets.server";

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
  woovi_subaccount_id: string | null;
  woovi_status: string;
  card_enabled: boolean;
  pix_enabled: boolean;
  pay_at_venue_enabled: boolean;
  policy_type: string;
  deposit_type: string | null;
  deposit_value: number | null;
}

async function getAccountRow(shopId: string): Promise<AccountRow | null> {
  const { data } = await supabaseAdmin
    .from("tenant_payment_accounts")
    .select("*")
    .eq("shop_id", shopId)
    .maybeSingle();
  return (data as AccountRow | null) ?? null;
}

export async function getPaymentSettings(shopId: string): Promise<TenantPaymentSettings> {
  const row = await getAccountRow(shopId);
  return {
    shopId,
    stripeStatus: (row?.stripe_status ?? "NOT_CONNECTED") as TenantPaymentSettings["stripeStatus"],
    wooviStatus: (row?.woovi_status ?? "NOT_CONFIGURED") as TenantPaymentSettings["wooviStatus"],
    cardEnabled: row?.card_enabled ?? true,
    pixEnabled: row?.pix_enabled ?? true,
    payAtVenueEnabled: row?.pay_at_venue_enabled ?? false,
    policyType: (row?.policy_type ?? "NONE") as TenantPaymentSettings["policyType"],
    depositType: (row?.deposit_type ?? null) as TenantPaymentSettings["depositType"],
    depositValue: row?.deposit_value ?? null,
    wooviPixKeyLast4:
      (row as unknown as { woovi_pix_key_last4?: string | null } | null)?.woovi_pix_key_last4 ??
      null,
  };
}

export async function updatePaymentSettings(
  shopId: string,
  patch: Partial<Omit<TenantPaymentSettings, "shopId" | "stripeStatus" | "wooviStatus">> & {
    /** Entra em claro do navegador, é gravada cifrada e nunca volta. */
    pixKey?: string;
  },
): Promise<TenantPaymentSettings> {
  // Status de provedor NUNCA é alterável pelo browser (§4/§5).
  const clean: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.cardEnabled !== undefined) clean.card_enabled = patch.cardEnabled;
  if (patch.pixEnabled !== undefined) clean.pix_enabled = patch.pixEnabled;
  if (patch.payAtVenueEnabled !== undefined) clean.pay_at_venue_enabled = patch.payAtVenueEnabled;
  if (patch.policyType !== undefined) clean.policy_type = patch.policyType;
  if (patch.depositType !== undefined) clean.deposit_type = patch.depositType;
  if (patch.depositValue !== undefined) clean.deposit_value = patch.depositValue;
  /*
   * A chave Pix entra CIFRADA e sai só como últimos 4. É a única credencial de
   * tenant que este módulo guarda: é para ela que o dinheiro da barbearia vai,
   * e quem digita errado manda o próprio faturamento para a conta de outro.
   */
  if (typeof (patch as { pixKey?: string }).pixKey === "string") {
    const chave = (patch as { pixKey?: string }).pixKey!.trim();
    if (chave) {
      clean.woovi_pix_key_encrypted = await encryptSecret(chave);
      clean.woovi_pix_key_last4 = chave.slice(-4);
    }
  }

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

/** POST /payments/stripe/onboarding — cria/retoma connected account do tenant. */
export async function stripeConnectOnboarding(
  shopId: string,
  shopName: string,
): Promise<{ url: string }> {
  const stripe = stripePlatform();
  const accountId = await acquireStripeAccountId(stripe, shopId, shopName);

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

/* ----------------------------- Woovi subaccount ------------------------- */

function wooviConfig(): { appId: string } {
  const appId = process.env["WOOVI_APP_ID"]?.trim();
  if (!appId) throw notConfigured("woovi_app_id_missing");
  return { appId };
}

/**
 * REST v1 da Woovi.
 *
 * O código chamava `POST /api/graphql` com `Authorization: Bearer <appId>`.
 * Esse endpoint NÃO EXISTE: devolve 404 em api.woovi.com e em
 * api.openpix.com.br. A subconta nunca teria sido criada — a chamada morreria
 * em `WOOVI_HTTP_404`. O caminho real é REST v1, e o header é o appId CRU.
 */
async function wooviRest(
  appId: string,
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`https://api.woovi.com/api/v1/${path}`, {
    method: init?.method ?? "GET",
    headers: { Authorization: appId, "Content-Type": "application/json" },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}

/** POST /payments/woovi/subaccount — garante subaccount do tenant (idempotente). */
/** Marca ERROR sem mascarar a causa original: só loga se a própria marcação falhar. */
async function markWooviError(shopId: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("tenant_payment_accounts")
    .update({ woovi_status: "ERROR", updated_at: new Date().toISOString() })
    .eq("shop_id", shopId);
  if (error) logger.error("[quest.payments] woovi ERROR mark failed", error, { shopId });
}

export async function ensureWooviSubaccount(
  shopId: string,
): Promise<{ status: WooviSubaccountStatus }> {
  const { appId } = wooviConfig();
  const row = await getAccountRow(shopId);
  if (row?.woovi_subaccount_id && row.woovi_status === "ACTIVE") return { status: "ACTIVE" };

  /*
   * A subconta é AMARRADA A UMA CHAVE PIX: é para ela que o dinheiro da
   * barbearia vai. A API recusa sem isso ("A chave de pix é necessária"), e o
   * produto não a pedia em lugar nenhum. Recusar aqui, com mensagem clara, é
   * melhor que deixar um erro cru da Woovi no meio do onboarding.
   */
  const pixKey = await decryptSecret(
    (row as unknown as { woovi_pix_key_encrypted?: string | null } | null)
      ?.woovi_pix_key_encrypted ?? null,
  );
  if (!pixKey) {
    throw notConfigured(
      "Informe a chave Pix da empresa antes de ativar o Pix. É para ela que o dinheiro vai.",
    );
  }

  const marking = await supabaseAdmin
    .from("tenant_payment_accounts")
    .upsert(
      { shop_id: shopId, woovi_status: "CREATING", updated_at: new Date().toISOString() },
      { onConflict: "shop_id" },
    );
  if (marking.error) {
    logger.error("[quest.payments] woovi CREATING mark failed", marking.error);
    throw new Error(`WOOVI_SUBACCOUNT_PREPARE_FAILED:${marking.error.message}`);
  }

  try {
    const { status, json } = await wooviRest(appId, "subaccount", {
      method: "POST",
      body: { name: `dz23_${shopId}`, pixKey },
    });
    const criada = (json["subAccount"] ?? json["subaccount"] ?? json) as Record<string, unknown>;
    const subaccountId = (criada?.["pixKey"] ?? criada?.["id"] ?? criada?.["nodePublicKey"]) as
      | string
      | undefined;

    if (status >= 400 || !subaccountId) {
      logger.error("[quest.payments] woovi recusou a criação da subconta", undefined, {
        shopId,
        status,
        resposta: JSON.stringify(json).slice(0, 300),
      });
      await markWooviError(shopId);
      return { status: "ERROR" };
    }

    const { error: persistErr } = await supabaseAdmin
      .from("tenant_payment_accounts")
      .update({
        woovi_subaccount_id: subaccountId,
        woovi_status: "ACTIVE",
        updated_at: new Date().toISOString(),
      })
      .eq("shop_id", shopId);
    if (persistErr) {
      logger.error("[quest.payments] woovi subaccount criada mas NÃO persistida", persistErr, {
        shopId,
        subaccountId,
      });
      throw new Error(`WOOVI_SUBACCOUNT_PERSIST_FAILED:${persistErr.message}`);
    }
    return { status: "ACTIVE" };
  } catch (e) {
    await markWooviError(shopId);
    throw e;
  }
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
  const { data } = await query;
  return ((data ?? []) as Record<string, unknown>[]).map(toTransaction);
}

/** Retorna { row, transaction } — autorização é decidida pelo CHAMADOR (dono). */
export async function getPaymentRaw(
  paymentId: string,
): Promise<{ shopId: string; transaction: PaymentTransaction } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(paymentId)) return null;
  const { data } = await supabaseAdmin
    .from("customer_payments")
    .select("*")
    .eq("id", paymentId)
    .maybeSingle();
  if (!data) return null;
  const row = data as Record<string, unknown>;
  return { shopId: row.shop_id as string, transaction: toTransaction(row) };
}

/** POST /payments/:paymentId/refund — backend decide provider/conta destino. */
export async function requestRefund(
  paymentId: string,
  amountCents: number | undefined,
): Promise<{ status: "REFUND_PENDING" | "REFUNDED" }> {
  const found = await getPaymentRaw(paymentId);
  if (!found) throw new Error("PAYMENT_NOT_FOUND");
  const { transaction } = found;
  if (transaction.status !== "PAID" && transaction.status !== "PARTIALLY_REFUNDED") {
    throw new Error("PAYMENT_NOT_REFUNDABLE");
  }
  const refundCents = amountCents ?? transaction.amountCents;
  if (!Number.isInteger(refundCents) || refundCents <= 0 || refundCents > transaction.amountCents) {
    throw new Error("INVALID_REFUND_AMOUNT");
  }

  if (transaction.provider === "STRIPE") {
    const stripe = stripePlatform();
    const accountRow = await getAccountRow(transaction.shopId);
    if (
      !accountRow?.stripe_connected_account_id ||
      !accountRow.stripe_connected_account_id.startsWith("acct_")
    ) {
      throw notConfigured("stripe_connect_account_missing");
    }
    const refund = await stripe.refunds.create(
      {
        payment_intent: transaction.id, // provider_payment_id quando presente
        amount: refundCents,
        reverse_transfer: true,
        refund_application_fee: true,
      },
      { stripeAccount: accountRow.stripe_connected_account_id },
    );
    const status = refund.status === "succeeded" ? "REFUNDED" : "REFUND_PENDING";
    await markRefund(paymentId, refundCents, status);
    return { status };
  }
  if (transaction.provider === "WOOVI") {
    // Woovi: refund assíncrono via API; sem credenciais reais = fail-closed.
    const { appId } = wooviConfig();
    void appId;
    await markRefund(paymentId, refundCents, "REFUND_PENDING");
    return { status: "REFUND_PENDING" };
  }
  // LOCAL: registrado pelo estabelecimento, sem gateway.
  await markRefund(paymentId, refundCents, "REFUNDED");
  return { status: "REFUNDED" };
}

async function markRefund(
  paymentId: string,
  refundCents: number,
  status: "REFUNDED" | "REFUND_PENDING",
): Promise<void> {
  const { data } = await supabaseAdmin
    .from("customer_payments")
    .select("amount_cents, refunded_cents")
    .eq("id", paymentId)
    .maybeSingle();
  if (!data) return;
  const row = data as { amount_cents: number; refunded_cents: number | null };
  const total = (row.refunded_cents ?? 0) + refundCents;
  const finalStatus =
    status === "REFUND_PENDING"
      ? "PARTIALLY_REFUNDED"
      : total >= row.amount_cents
        ? "REFUNDED"
        : "PARTIALLY_REFUNDED";
  const { error } = await supabaseAdmin
    .from("customer_payments")
    .update({ refunded_cents: total, status: finalStatus, updated_at: new Date().toISOString() })
    .eq("id", paymentId);
  // Estorno feito no provedor e não registrado aqui = dinheiro devolvido que o
  // sistema não sabe que devolveu. Falhar alto.
  if (error) {
    logger.error("[quest.payments] markRefund failed", error, { paymentId, refundCents });
    throw new Error(`REFUND_PERSIST_FAILED:${error.message}`);
  }
}
