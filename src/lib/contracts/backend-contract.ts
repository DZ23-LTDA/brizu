/**
 * Fronteira Lovable (frontend) x Quest (backend).
 *
 * Este módulo define APENAS contratos tipados. Nenhuma operação sensível é
 * executada aqui: enquanto o Quest não implementar os endpoints reais, todas as
 * chamadas retornam um resultado explícito `BACKEND_NOT_IMPLEMENTED`.
 *
 * REGRA: o frontend nunca inventa sucesso. Nunca simula dados de produção.
 */

/** Estados possíveis de disponibilidade de um recurso de backend. */
export type BackendAvailability =
  | "AVAILABLE"
  | "NOT_CONFIGURED"
  | "CONNECTED"
  | "DEGRADED"
  | "ERROR"
  | "ACTION_REQUIRED"
  | "NOT_AVAILABLE"
  | "BACKEND_NOT_IMPLEMENTED";

export type BackendOk<T> = { ok: true; data: T };

export type BackendError = {
  ok: false;
  /** Código estável para a UI decidir o que renderizar. */
  code: BackendAvailability | "UNAUTHORIZED" | "FORBIDDEN" | "RATE_LIMITED" | "ERROR";
  /** Mensagem amigável em pt-BR, pronta para exibição. */
  message: string;
};

export type BackendResult<T> = BackendOk<T> | BackendError;

/** Resultado padrão enquanto o endpoint não existe no servidor do Quest. */
export function backendNotImplemented(endpoint: string): BackendError {
  return {
    ok: false,
    code: "BACKEND_NOT_IMPLEMENTED",
    message: `Recurso indisponível: o endpoint "${endpoint}" ainda não foi disponibilizado pelo servidor.`,
  };
}

/**
 * Descritor de endpoint exigido do backend. Usado para gerar a lista
 * BACKEND_ENDPOINTS_REQUIRED entregue ao Quest.
 */
export interface BackendEndpointSpec {
  domain:
    | "GOOGLE_CALENDAR"
    | "META_WHATSAPP"
    | "EVOLUTION"
    | "STRIPE"
    | "WOOVI"
    | "BLOG"
    | "PAYMENTS";
  method: "GET" | "POST" | "PATCH" | "DELETE";
  pathProposed: string;
  authRequired: boolean;
  requestType: string;
  responseType: string;
  errorStates: string[];
  idempotencyRequired: boolean;
  notes?: string;
}
