/**
 * Cliente REST de CUSTOMER_PAYMENTS (browser). Anexa o Bearer da sessão
 * Supabase e Idempotency-Key onde o contrato exige. Nunca envia amount/preço:
 * valor, moeda, destino e taxa são resolvidos server-side.
 *
 * Cobre os 7 endpoints de `payments-core.contract.ts` mais o checkout de
 * cliente final.
 */
import { supabase } from "@/integrations/supabase/client";
import { pedirConfirmacao } from "@/lib/conta/pedir-confirmacao";
import type {
  PaymentTransaction,
  TenantPaymentSettings,
} from "@/lib/contracts/payments-core.contract";

function createIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) {
    throw new Error(
      "Web Crypto indisponível: não foi possível criar uma chave de idempotência segura.",
    );
  }
  if (typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }

  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
async function authed<T>(path: string, init?: RequestInit & { idempotent?: boolean }): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const headers = new Headers(init?.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  headers.set("Content-Type", "application/json");
  if (init?.idempotent && !headers.has("Idempotency-Key")) {
    headers.set("Idempotency-Key", createIdempotencyKey());
  }
  const res = await fetch(path, { ...init, headers });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    data?: T;
    error?: { code?: string; message?: string };
  };
  if (!res.ok || json?.ok === false) {
    if (json?.error?.code === "CONFIRMACAO_NECESSARIA") pedirConfirmacao();
    // Preferimos a MENSAGEM específica (ex.: "Connect ainda não habilitado…");
    // o código é fallback só quando o servidor não mandou mensagem legível.
    const msg = json?.error?.message;
    throw new Error(
      msg && msg !== json?.error?.code ? msg : (json?.error?.code ?? `HTTP_${res.status}`),
    );
  }
  return (json.data ?? (json as unknown)) as T;
}

type CustomerChargeClientInput = {
  method: "PIX" | "CARD";
  serviceId?: string;
  appointmentId?: string;
  clientId?: string;
  customerName?: string;
};
type CustomerChargeClientResult = {
  paymentId: string;
  provider: "STRIPE";
  status: string;
  amountCents: number;
  checkoutUrl?: string;
  pixCode?: string;
  pixQrImageUrl?: string;
};

export const paymentsClient = {
  getSettings: (shopId: string) =>
    authed<TenantPaymentSettings>(`/api/shops/${shopId}/payments/settings`),

  updateSettings: (
    shopId: string,
    patch: Partial<Omit<TenantPaymentSettings, "shopId" | "stripeStatus">>,
  ) =>
    authed<TenantPaymentSettings>(`/api/shops/${shopId}/payments/settings`, {
      method: "PATCH",
      body: JSON.stringify(patch),
      idempotent: true,
    }),

  getStripeOnboardingUrl: (shopId: string) =>
    authed<{ url: string }>(`/api/shops/${shopId}/payments/stripe/onboarding`, { method: "POST" }),

  listPayments: (shopId: string, filters?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (filters?.from) qs.set("from", filters.from);
    if (filters?.to) qs.set("to", filters.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return authed<PaymentTransaction[]>(`/api/shops/${shopId}/payments${suffix}`);
  },

  createCharge: (shopId: string, input: CustomerChargeClientInput) =>
    authed<CustomerChargeClientResult>(`/api/shops/${shopId}/payments`, {
      method: "POST",
      body: JSON.stringify(input),
      idempotent: true,
    }),

  getPaymentDetail: (paymentId: string) => authed<PaymentTransaction>(`/api/payments/${paymentId}`),

  /**
   * `chave`: Idempotency-Key fixa da tela (a mesma em repetições do mesmo pedido,
   * ex.: resposta perdida); sem ela, cada chamada gera uma chave nova.
   */
  requestRefund: (paymentId: string, amountCents?: number, chave?: string) =>
    authed<{ status: "REFUND_PENDING" | "REFUNDED" }>(`/api/payments/${paymentId}/refund`, {
      method: "POST",
      body: JSON.stringify({ amountCents }),
      idempotent: true,
      ...(chave ? { headers: { "Idempotency-Key": chave } } : {}),
    }),
};
