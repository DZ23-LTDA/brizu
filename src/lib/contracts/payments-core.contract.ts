/**
 * Contrato de Recebimentos Multitenant (Stripe Connect Express: cartão e Pix).
 * A subconta Woovi saiu em 2026-11-27: os recebimentos das lojas são só Stripe.
 * Frontend apenas solicita onboarding e consulta status.
 * Nenhuma chave secreta ou ID de conta trafega no browser.
 */
import { backendNotImplemented, type BackendResult } from "./backend-contract";

/**
 * "WOOVI" fica SÓ para ler linhas antigas de customer_payments (o enum do banco
 * ainda tem o valor). Nada novo é criado com ele, e o estorno o recusa.
 */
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
  cardEnabled: boolean;
  pixEnabled: boolean;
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
  provider: PaymentProvider;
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
    data: Partial<Omit<TenantPaymentSettings, "shopId" | "stripeStatus">>,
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
