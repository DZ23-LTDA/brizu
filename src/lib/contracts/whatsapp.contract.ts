/**
 * Contrato frontend ↔ backend para WhatsApp (Meta Cloud API BYOC + Evolution).
 *
 * O frontend nunca recebe token completo, App Secret, nem a EVOLUTION_API_KEY
 * mestre. Apenas metadata segura (`credentialConfigured`, `credentialLast4`)
 * devolvida pelo backend — a máscara NÃO é derivada no browser.
 */
import {
  backendNotImplemented,
  type BackendEndpointSpec,
  type BackendResult,
} from "./backend-contract";

export type WhatsAppProvider = "META" | "EVOLUTION";

export const META_STATES = [
  "NOT_CONFIGURED",
  "VALIDATING",
  "CONNECTED",
  "ERROR",
  "TOKEN_EXPIRED",
  "DISABLED",
] as const;
export type MetaState = (typeof META_STATES)[number];

export const EVOLUTION_STATES = [
  "NO_INSTANCE",
  "CREATING",
  "QR_PENDING",
  "CONNECTED",
  "DISCONNECTED",
  "ERROR",
] as const;
type EvolutionState = (typeof EVOLUTION_STATES)[number];

/** Metadata segura de credencial. O secret nunca trafega para o browser. */
interface CredentialMetadata {
  configured: boolean;
  /** Últimos 4 caracteres, calculados NO BACKEND. Pode ser null. */
  last4: string | null;
  updatedAt: string | null;
}

export interface MetaWhatsAppStatus {
  shopId: string;
  state: MetaState;
  phoneNumberId: string | null;
  wabaId: string | null;
  displayPhoneNumber: string | null;
  accessToken: CredentialMetadata;
  appSecret: CredentialMetadata;
  lastValidatedAt: string | null;
  errorMessage: string | null;
  /**
   * B2 (20261124003122): a posse do número. PROVADA: a Meta confirmou, com o token da loja, que o
   * número está no WABA (o webhook entrega). A_CONFIRMAR: há número, mas sem prova (o webhook não
   * entrega até salvar ou testar de novo). SEM_NUMERO: nada salvo.
   */
  phoneOwnership: {
    state: "PROVADA" | "A_CONFIRMAR" | "SEM_NUMERO";
    verifiedAt: string | null;
    wabaId: string | null;
  };
}

/** Entrada do formulário Meta. Campos secretos só são enviados, nunca lidos. */
export interface MetaCredentialsInput {
  phoneNumberId: string;
  wabaId: string;
  accessToken?: string;
  appSecret?: string;
}

export interface EvolutionInstanceStatus {
  shopId: string;
  state: EvolutionState;
  instanceName: string | null;
  connectedNumber: string | null;
  /** QR em base64 (efêmero) — válido apenas enquanto state = QR_PENDING. */
  qrCode: string | null;
  qrExpiresAt: string | null;
  errorMessage: string | null;
  /** Reconectar seguiu, mas o webhook não foi regravado (mensagens podem não chegar). */
  webhookAviso?: string | null;
}

export interface WhatsAppHubStatus {
  shopId: string;
  activeProvider: WhatsAppProvider | null;
  meta: MetaWhatsAppStatus;
  evolution: EvolutionInstanceStatus;
}

export const PROVIDER_SWITCH_NOTICE =
  "Trocar a forma de conexão não apagará seu histórico de conversas, clientes ou CRM.";

/* --------------------------- API client stubs --------------------------- */

export const whatsappApi = {
  getHubStatus(shopId: string): Promise<BackendResult<WhatsAppHubStatus>> {
    void shopId;
    return Promise.resolve(backendNotImplemented("GET /api/shops/:shopId/whatsapp"));
  },
  switchProvider(
    shopId: string,
    provider: WhatsAppProvider,
  ): Promise<BackendResult<{ activeProvider: WhatsAppProvider }>> {
    void shopId;
    void provider;
    return Promise.resolve(backendNotImplemented("PATCH /api/shops/:shopId/whatsapp/provider"));
  },
  saveMetaCredentials(
    shopId: string,
    input: MetaCredentialsInput,
  ): Promise<BackendResult<MetaWhatsAppStatus>> {
    void shopId;
    void input;
    return Promise.resolve(backendNotImplemented("PUT /api/shops/:shopId/whatsapp/meta"));
  },
  testMetaConnection(shopId: string): Promise<BackendResult<MetaWhatsAppStatus>> {
    void shopId;
    return Promise.resolve(backendNotImplemented("POST /api/shops/:shopId/whatsapp/meta/test"));
  },
  disableMeta(shopId: string): Promise<BackendResult<{ state: MetaState }>> {
    void shopId;
    return Promise.resolve(backendNotImplemented("POST /api/shops/:shopId/whatsapp/meta/disable"));
  },
  removeMeta(shopId: string): Promise<BackendResult<{ state: MetaState }>> {
    void shopId;
    return Promise.resolve(backendNotImplemented("DELETE /api/shops/:shopId/whatsapp/meta"));
  },
  createEvolutionInstance(shopId: string): Promise<BackendResult<EvolutionInstanceStatus>> {
    void shopId;
    return Promise.resolve(backendNotImplemented("POST /api/shops/:shopId/whatsapp/evolution"));
  },
  refreshEvolutionQr(shopId: string): Promise<BackendResult<EvolutionInstanceStatus>> {
    void shopId;
    return Promise.resolve(backendNotImplemented("POST /api/shops/:shopId/whatsapp/evolution/qr"));
  },
  reconnectEvolution(shopId: string): Promise<BackendResult<EvolutionInstanceStatus>> {
    void shopId;
    return Promise.resolve(
      backendNotImplemented("POST /api/shops/:shopId/whatsapp/evolution/reconnect"),
    );
  },
  disconnectEvolution(shopId: string): Promise<BackendResult<EvolutionInstanceStatus>> {
    void shopId;
    return Promise.resolve(
      backendNotImplemented("POST /api/shops/:shopId/whatsapp/evolution/disconnect"),
    );
  },
  deleteEvolutionInstance(shopId: string): Promise<BackendResult<{ state: EvolutionState }>> {
    void shopId;
    return Promise.resolve(backendNotImplemented("DELETE /api/shops/:shopId/whatsapp/evolution"));
  },
};

export const META_ENDPOINTS: BackendEndpointSpec[] = [
  {
    domain: "META_WHATSAPP",
    method: "GET",
    pathProposed: "/api/shops/:shopId/whatsapp",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "WhatsAppHubStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: false,
    notes:
      "Retornar apenas metadata (configured/last4). Nunca o token. A conta Meta institucional da DZ23 não pode aparecer como conexão do tenant.",
  },
  {
    domain: "META_WHATSAPP",
    method: "PATCH",
    pathProposed: "/api/shops/:shopId/whatsapp/provider",
    authRequired: true,
    requestType: "{ shopId: string; provider: 'META' | 'EVOLUTION' }",
    responseType: "{ activeProvider: 'META' | 'EVOLUTION' }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "NOT_CONFIGURED", "ERROR"],
    idempotencyRequired: true,
    notes: "Troca de provider não apaga histórico de conversas/CRM.",
  },
  {
    domain: "META_WHATSAPP",
    method: "PATCH",
    pathProposed: "/api/shops/:shopId/whatsapp/meta",
    authRequired: true,
    requestType: "MetaCredentialsInput",
    responseType: "MetaWhatsAppStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR", "TOKEN_EXPIRED"],
    idempotencyRequired: true,
    notes: "Criptografar accessToken/appSecret at rest. Campos vazios = manter valor atual.",
  },
  {
    domain: "META_WHATSAPP",
    method: "POST",
    pathProposed: "/api/shops/:shopId/whatsapp/meta/test",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "MetaWhatsAppStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "TOKEN_EXPIRED", "RATE_LIMITED", "ERROR"],
    idempotencyRequired: false,
  },
  {
    domain: "META_WHATSAPP",
    method: "POST",
    pathProposed: "/api/shops/:shopId/whatsapp/meta/disable",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "{ state: 'DISABLED' }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
  },
  {
    domain: "META_WHATSAPP",
    method: "DELETE",
    pathProposed: "/api/shops/:shopId/whatsapp/meta",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "{ state: 'NOT_CONFIGURED' }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
  },
];

export const EVOLUTION_ENDPOINTS: BackendEndpointSpec[] = [
  {
    domain: "EVOLUTION",
    method: "POST",
    pathProposed: "/api/shops/:shopId/whatsapp/evolution",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "EvolutionInstanceStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
    notes: "1 instância por tenant. API key mestre permanece no servidor.",
  },
  {
    domain: "EVOLUTION",
    method: "POST",
    pathProposed: "/api/shops/:shopId/whatsapp/evolution/qr",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "EvolutionInstanceStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "RATE_LIMITED", "ERROR"],
    idempotencyRequired: false,
    notes: "QR efêmero com expiração explícita.",
  },
  {
    domain: "EVOLUTION",
    method: "POST",
    pathProposed: "/api/shops/:shopId/whatsapp/evolution/reconnect",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "EvolutionInstanceStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
  },
  {
    domain: "EVOLUTION",
    method: "POST",
    pathProposed: "/api/shops/:shopId/whatsapp/evolution/disconnect",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "EvolutionInstanceStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
  },
  {
    domain: "EVOLUTION",
    method: "DELETE",
    pathProposed: "/api/shops/:shopId/whatsapp/evolution",
    authRequired: true,
    requestType: "{ shopId: string }",
    responseType: "{ state: 'NO_INSTANCE' }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
    notes: "Excluir instância não apaga histórico de mensagens já persistido.",
  },
];
