/**
 * Contrato de Recebimentos Multitenant (Stripe Connect / Woovi Subaccount).
 * Frontend apenas solicita onboarding e consulta status.
 * Nenhuma chave secreta ou ID de conta trafega no browser.
 */
import {
  backendNotImplemented,
  type BackendResult,
  type BackendEndpointSpec,
} from "./backend-contract";

export type PaymentProvider = "STRIPE" | "WOOVI" | "LOCAL";

export const STRIPE_ACCOUNT_STATUSES = [
  "NOT_CONNECTED",
  "ONBOARDING_PENDING",
  "REQUIREMENTS_DUE",
  "UNDER_REVIEW",
  "ACTIVE",
  "RESTRICTED",
  "DISABLED",
] as const;
export type StripeAccountStatus = (typeof STRIPE_ACCOUNT_STATUSES)[number];

export const WOOVI_SUBACCOUNT_STATUSES = [
  "NOT_CONFIGURED",
  "CREATING",
  "PENDING",
  "ACTIVE",
  "ERROR",
  "DISABLED",
] as const;
export type WooviSubaccountStatus = (typeof WOOVI_SUBACCOUNT_STATUSES)[number];

export const TRANSACTION_STATUSES = [
  "PENDING",
  "PROCESSING",
  "PAID",
  "FAILED",
  "EXPIRED",
  "CANCELLED",
  "REFUNDED",
  "PARTIALLY_REFUNDED",
  "CHARGEBACK",
] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

export type PaymentPolicyType = "NONE" | "FULL" | "DEPOSIT";

export interface TenantPaymentSettings {
  shopId: string;
  stripeStatus: StripeAccountStatus;
  wooviStatus: WooviSubaccountStatus;
  cardEnabled: boolean;
  pixEnabled: boolean;
  /**
   * Só os 4 últimos caracteres da chave Pix da barbearia, para a tela conferir
   * QUAL chave está cadastrada. A chave inteira nunca volta ao navegador: é
   * gravada cifrada e só o servidor a lê, ao criar a subconta.
   */
  wooviPixKeyLast4?: string | null;
  payAtVenueEnabled: boolean;
  policyType: PaymentPolicyType;
  depositType: "PERCENTAGE" | "FIXED" | null;
  depositValue: number | null;
}

export interface PaymentTransaction {
  id: string;
  shopId: string;
  appointmentId: string | null;
  customerId: string;
  customerName: string;
  serviceName: string;
  amountCents: number;
  method: "CARD" | "PIX" | "LOCAL";
  status: TransactionStatus;
  provider: "STRIPE" | "WOOVI" | "LOCAL";
  createdAt: string;
  depositAmountCents?: number;
  balanceAmountCents?: number;
}

export const paymentsApi = {
  getSettings(shopId: string): Promise<BackendResult<TenantPaymentSettings>> {
    void shopId;
    return Promise.resolve(backendNotImplemented("GET /api/shops/:shopId/payments/settings"));
  },

  updateSettings(
    shopId: string,
    data: Partial<Omit<TenantPaymentSettings, "shopId" | "stripeStatus" | "wooviStatus">>,
  ): Promise<BackendResult<TenantPaymentSettings>> {
    void shopId;
    void data;
    return Promise.resolve(backendNotImplemented("PATCH /api/shops/:shopId/payments/settings"));
  },

  getStripeOnboardingUrl(shopId: string): Promise<BackendResult<{ url: string }>> {
    void shopId;
    return Promise.resolve(
      backendNotImplemented("POST /api/shops/:shopId/payments/stripe/onboarding"),
    );
  },

  createWooviSubaccount(shopId: string): Promise<BackendResult<{ status: WooviSubaccountStatus }>> {
    void shopId;
    return Promise.resolve(
      backendNotImplemented("POST /api/shops/:shopId/payments/woovi/subaccount"),
    );
  },

  listPayments(
    shopId: string,
    filters: { from?: string; to?: string },
  ): Promise<BackendResult<PaymentTransaction[]>> {
    void shopId;
    void filters;
    return Promise.resolve(backendNotImplemented("GET /api/shops/:shopId/payments"));
  },

  getPaymentDetail(paymentId: string): Promise<BackendResult<PaymentTransaction>> {
    void paymentId;
    return Promise.resolve(backendNotImplemented("GET /api/payments/:paymentId"));
  },

  requestRefund(
    paymentId: string,
    amountCents?: number,
  ): Promise<BackendResult<{ status: "REFUND_PENDING" | "REFUNDED" }>> {
    void paymentId;
    void amountCents;
    return Promise.resolve(backendNotImplemented("POST /api/payments/:paymentId/refund"));
  },
};

export const PAYMENT_CORE_ENDPOINTS: BackendEndpointSpec[] = [
  {
    domain: "PAYMENTS",
    method: "GET",
    pathProposed: "/api/shops/:shopId/payments/settings",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "TenantPaymentSettings",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: false,
  },
  {
    domain: "PAYMENTS",
    method: "PATCH",
    pathProposed: "/api/shops/:shopId/payments/settings",
    authRequired: true,
    requestType: "Partial<TenantPaymentSettings>",
    responseType: "TenantPaymentSettings",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
  },
  {
    domain: "PAYMENTS",
    method: "POST",
    pathProposed: "/api/shops/:shopId/payments/stripe/onboarding",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "{ url: string }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: false,
    notes: "Retorna URL para o Stripe Hosted Onboarding.",
  },
  {
    domain: "PAYMENTS",
    method: "POST",
    pathProposed: "/api/shops/:shopId/payments/woovi/subaccount",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "{ status: WooviSubaccountStatus }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
  },
  {
    domain: "PAYMENTS",
    method: "GET",
    pathProposed: "/api/shops/:shopId/payments",
    authRequired: true,
    requestType: "{ shopId: string; from?: string; to?: string }",
    responseType: "PaymentTransaction[]",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: false,
  },
  {
    domain: "PAYMENTS",
    method: "GET",
    pathProposed: "/api/payments/:paymentId",
    authRequired: true,
    requestType: "{ paymentId: string }",
    responseType: "PaymentTransaction",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: false,
  },
  {
    domain: "PAYMENTS",
    method: "POST",
    pathProposed: "/api/payments/:paymentId/refund",
    authRequired: true,
    requestType: "{ paymentId: string; amountCents?: number }",
    responseType: "{ status: string }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
  },
];
