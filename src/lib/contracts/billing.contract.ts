/**
 * Contrato frontend ↔ backend para cobrança.
 *
 * CARTÃO / ASSINATURA → Stripe
 * PIX                 → Woovi
 *
 * Nenhum price_id, product_id, API key ou secret é hardcoded no frontend:
 * os planos e seus identificadores vêm do backend.
 */
import {
  backendNotImplemented,
  type BackendEndpointSpec,
  type BackendResult,
} from "./backend-contract";

export const PAYMENT_STATUSES = [
  "pending",
  "paid",
  "failed",
  "past_due",
  "cancelled",
  "refunded",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export type PaymentMethodKind = "CARD_SUBSCRIPTION" | "PIX";

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  pending: "Aguardando pagamento",
  paid: "Pago",
  failed: "Pagamento recusado",
  past_due: "Pagamento em atraso",
  cancelled: "Cancelado",
  refunded: "Reembolsado",
};

export type PaymentStatusTone = "neutral" | "success" | "warning" | "danger";

export const PAYMENT_STATUS_TONE: Record<PaymentStatus, PaymentStatusTone> = {
  pending: "neutral",
  paid: "success",
  failed: "danger",
  past_due: "warning",
  cancelled: "neutral",
  refunded: "warning",
};

/** Plano vindo do backend — o identificador do gateway nunca é escrito no código. */
export interface BillingPlanOption {
  /** Identificador interno do plano no DZ23 (não é price_id da Stripe). */
  planCode: string;
  name: string;
  /** Valor em centavos para evitar erro de ponto flutuante. */
  amountCents: number;
  interval: "month" | "sixMonth" | "year";
  methods: PaymentMethodKind[];
}

export interface BillingSubscriptionSummary {
  shopId: string;
  method: PaymentMethodKind | null;
  status: PaymentStatus | null;
  planCode: string | null;
  currentPeriodEnd: string | null;
  /** Gateway responsável, apenas informativo. */
  gateway: "STRIPE" | "WOOVI" | null;
}

export interface PixChargeSummary {
  chargeId: string;
  status: PaymentStatus;
  amountCents: number;
  /** Copia-e-cola do PIX; gerado pelo backend. */
  brCode: string | null;
  qrCodeImage: string | null;
  expiresAt: string | null;
}

export const billingApi = {
  listPlans(): Promise<BackendResult<BillingPlanOption[]>> {
    return Promise.resolve(backendNotImplemented("GET /api/billing/plans"));
  },
  getSubscription(shopId: string): Promise<BackendResult<BillingSubscriptionSummary>> {
    void shopId;
    return Promise.resolve(backendNotImplemented("GET /api/shops/:shopId/billing/subscription"));
  },
  createStripeCheckout(
    shopId: string,
    planCode: string,
  ): Promise<BackendResult<{ checkoutUrl: string }>> {
    void shopId;
    void planCode;
    return Promise.resolve(
      backendNotImplemented("POST /api/shops/:shopId/billing/stripe/checkout"),
    );
  },
  openStripePortal(shopId: string): Promise<BackendResult<{ portalUrl: string }>> {
    void shopId;
    return Promise.resolve(backendNotImplemented("POST /api/shops/:shopId/billing/stripe/portal"));
  },
  createPixCharge(shopId: string, planCode: string): Promise<BackendResult<PixChargeSummary>> {
    void shopId;
    void planCode;
    return Promise.resolve(backendNotImplemented("POST /api/shops/:shopId/billing/woovi/charge"));
  },
  getPixCharge(chargeId: string): Promise<BackendResult<PixChargeSummary>> {
    void chargeId;
    return Promise.resolve(backendNotImplemented("GET /api/billing/woovi/charges/:chargeId"));
  },
};

export const STRIPE_ENDPOINTS: BackendEndpointSpec[] = [
  {
    domain: "STRIPE",
    method: "GET",
    pathProposed: "/api/billing/plans",
    authRequired: true,
    requestType: "void",
    responseType: "BillingPlanOption[]",
    errorStates: ["UNAUTHORIZED", "ERROR"],
    idempotencyRequired: false,
    notes: "price_id/product_id resolvidos no servidor a partir do planCode.",
  },
  {
    domain: "STRIPE",
    method: "GET",
    pathProposed: "/api/shops/:shopId/billing/subscription",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "BillingSubscriptionSummary",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: false,
  },
  {
    domain: "STRIPE",
    method: "POST",
    pathProposed: "/api/shops/:shopId/billing/stripe/checkout",
    authRequired: true,
    requestType: "{ shopId: string; planCode: string }",
    responseType: "{ checkoutUrl: string }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "NOT_CONFIGURED", "ERROR"],
    idempotencyRequired: true,
    notes: "Status de assinatura só muda via webhook assinado, nunca pelo retorno do browser.",
  },
  {
    domain: "STRIPE",
    method: "POST",
    pathProposed: "/api/shops/:shopId/billing/stripe/portal",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "{ portalUrl: string }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "NOT_CONFIGURED", "ERROR"],
    idempotencyRequired: false,
  },
];

export const WOOVI_ENDPOINTS: BackendEndpointSpec[] = [
  {
    domain: "WOOVI",
    method: "POST",
    pathProposed: "/api/shops/:shopId/billing/woovi/charge",
    authRequired: true,
    requestType: "{ shopId: string; planCode: string }",
    responseType: "PixChargeSummary",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "NOT_CONFIGURED", "RATE_LIMITED", "ERROR"],
    idempotencyRequired: true,
    notes: "Idempotency-Key por (shopId, planCode, janela) para evitar cobrança duplicada.",
  },
  {
    domain: "WOOVI",
    method: "GET",
    pathProposed: "/api/billing/woovi/charges/:chargeId",
    authRequired: true,
    requestType: "{ chargeId: string }",
    responseType: "PixChargeSummary",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: false,
  },
];
