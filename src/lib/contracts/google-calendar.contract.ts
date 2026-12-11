/**
 * Contrato frontend ↔ backend para Google Agenda por profissional.
 *
 * O frontend NÃO executa OAuth, não guarda tokens e nunca recebe
 * access_token / refresh_token. Apenas metadata segura.
 */
import type { BackendEndpointSpec, BackendError, BackendResult } from "./backend-contract";

export const GOOGLE_CALENDAR_STATES = [
  "NOT_CONNECTED",
  "CONNECTING",
  "CONNECTED",
  "SYNCING",
  "ATTENTION_REQUIRED",
  "TOKEN_EXPIRED",
  "ERROR",
  "DISCONNECTED",
] as const;
export type GoogleCalendarState = (typeof GOOGLE_CALENDAR_STATES)[number];

export const CALENDAR_MODES = ["DZ23_ONLY", "GOOGLE_SYNC", "GOOGLE_PRIMARY_AVAILABILITY"] as const;
export type CalendarMode = (typeof CALENDAR_MODES)[number];
export const DEFAULT_CALENDAR_MODE: CalendarMode = "GOOGLE_SYNC";

export const CALENDAR_MODE_LABELS: Record<CalendarMode, { title: string; description: string }> = {
  DZ23_ONLY: {
    title: "Somente Brizu",
    description: "A agenda do profissional vive apenas no Brizu. Nada é enviado ou lido do Google.",
  },
  GOOGLE_SYNC: {
    title: "Sincronizar com o Google",
    description:
      "Agendamentos do Brizu aparecem no Google e compromissos pessoais bloqueiam horários sem expor detalhes.",
  },
  GOOGLE_PRIMARY_AVAILABILITY: {
    title: "Google define a disponibilidade",
    description:
      "A agenda do Google é a fonte principal de horários livres. Use quando o profissional já organiza tudo por lá.",
  },
};

/** Metadata segura devolvida pelo backend. Nunca contém tokens. */
export interface GoogleCalendarStatus {
  professionalId: string;
  state: GoogleCalendarState;
  /** E-mail da conta Google conectada (ex.: barbeiro@gmail.com). */
  googleAccountEmail: string | null;
  /** Identificador e nome do calendário escolhido. */
  calendarId: string | null;
  calendarName: string | null;
  mode: CalendarMode;
  /** ISO 8601 da última sincronização bem-sucedida. */
  lastSyncedAt: string | null;
  /** Mensagem amigável em pt-BR quando state = ERROR / ATTENTION_REQUIRED. */
  errorMessage: string | null;
}

export interface GoogleCalendarOption {
  id: string;
  name: string;
  primary: boolean;
}

/** Convite temporário para profissional SEM login DZ23 conectar o Google dele. */
export interface GoogleConnectInvite {
  inviteId: string;
  /** URL completa e temporária que o profissional abre no celular dele. */
  url: string;
  expiresAt: string;
  status: "PENDING" | "USED" | "EXPIRED" | "REVOKED";
}

export interface GoogleBusyBlock {
  start: string;
  end: string;
  /** O backend NUNCA envia título, descrição, local ou participantes. */
  source: "GOOGLE";
}

/* ------------------------------------------------------------------ */
/* API client — chamadas reais às rotas /api/** já implementadas         */
/* ------------------------------------------------------------------ */

/** Envelope de resposta das rotas /api/** (ver apiOk/apiError em auth-api.server.ts). */
type ApiEnvelope<T> =
  | { ok: true; data: T }
  | { ok: false; error?: { code?: string; message?: string } };

type ApiMethod = "GET" | "POST" | "PATCH" | "DELETE";

function base(professionalId: string): string {
  return `/api/professionals/${encodeURIComponent(professionalId)}/google-calendar`;
}

/**
 * Chave nova a cada clique: `withIdempotency` protege contra o REENVIO da mesma
 * requisição (retry de rede, duplo clique), não contra ações repetidas de
 * propósito — reaproveitar a chave devolveria a resposta antiga gravada.
 */
function newIdempotencyKey(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function networkError(): BackendError {
  return {
    ok: false,
    code: "ERROR",
    message: "Não foi possível falar com o servidor. Verifique a conexão e tente novamente.",
  };
}

function unexpectedPayload(): BackendError {
  return {
    ok: false,
    code: "ERROR",
    message: "O servidor respondeu em um formato inesperado. Tente novamente em instantes.",
  };
}

/** Traduz (status HTTP, código do servidor) em código estável + texto pt-BR. */
function toBackendError(httpStatus: number, serverCode?: string): BackendError {
  switch (serverCode) {
    case "UNAUTHORIZED":
      return {
        ok: false,
        code: "UNAUTHORIZED",
        message: "Sua sessão expirou. Entre novamente para configurar a Google Agenda.",
      };
    case "FORBIDDEN":
      return {
        ok: false,
        code: "FORBIDDEN",
        message: "Você não tem permissão para gerenciar a agenda deste profissional.",
      };
    case "NOT_CONFIGURED":
      // 409 = não há conta Google vinculada; 503 = servidor sem credenciais OAuth.
      return {
        ok: false,
        code: "NOT_CONFIGURED",
        message:
          httpStatus === 503
            ? "A integração com o Google não está configurada neste servidor."
            : "Nenhuma conta Google conectada para este profissional.",
      };
    case "TOKEN_EXPIRED":
      // Depende de uma ação do usuário (reconectar), não é falha do servidor.
      return {
        ok: false,
        code: "ACTION_REQUIRED",
        message: "A autorização do Google expirou. Reconecte a conta Google deste profissional.",
      };
    case "RATE_LIMITED":
      return {
        ok: false,
        code: "RATE_LIMITED",
        message: "Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.",
      };
    case "INVALID_CALENDAR":
      return {
        ok: false,
        code: "ERROR",
        message: "Esse calendário não pertence à conta Google conectada.",
      };
    // Falhas transitórias (não ficam gravadas na idempotência): repetir resolve.
    case "GOOGLE_UNAVAILABLE":
      return {
        ok: false,
        code: "ERROR",
        message: "Não foi possível falar com o Google agora. Tente de novo em instantes.",
      };
    case "CALENDAR_NOT_SAVED":
      return {
        ok: false,
        code: "ERROR",
        message: "A escolha do calendário não foi salva. Tente de novo.",
      };
    case "SYNC_STATE_UNCONFIRMED":
      return {
        ok: false,
        code: "ERROR",
        message: "A sincronização rodou, mas não foi confirmada. Tente de novo.",
      };
    case "DISCONNECTING":
      return {
        ok: false,
        code: "ERROR",
        message: "A conta Google está sendo desconectada. Aguarde terminar e tente de novo.",
      };
    case "SYNC_IN_PROGRESS":
      return {
        ok: false,
        code: "ERROR",
        message: "Já existe uma sincronização em andamento. Aguarde um pouco e tente de novo.",
      };
    case "INVALID_REQUEST":
      return {
        ok: false,
        code: "ERROR",
        message: "O servidor recusou os dados enviados. Recarregue a página e tente de novo.",
      };
    case "NOT_FOUND":
      return { ok: false, code: "ERROR", message: "Registro não encontrado no servidor." };
    default:
      return {
        ok: false,
        code: "ERROR",
        message: `Falha na Google Agenda (HTTP ${httpStatus}). Tente novamente em instantes.`,
      };
  }
}

/** Token do usuário logado; `requireApiAuth` exige Authorization: Bearer <JWT>. */
async function getAccessToken(): Promise<string | null> {
  try {
    // Import dinâmico: quem importa só os TIPOS deste contrato (inclusive no
    // servidor) não arrasta o client Supabase do browser junto.
    const { supabase } = await import("@/integrations/supabase/client");
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    // Sem client Supabase utilizável (env ausente, SSR): trata como sem sessão.
    return null;
  }
}

async function apiRequest<T>(opts: {
  method: ApiMethod;
  path: string;
  body?: unknown;
  /** Rotas envolvidas em `withIdempotency` exigem o header Idempotency-Key. */
  idempotent?: boolean;
}): Promise<BackendResult<T>> {
  const token = await getAccessToken();
  if (!token) {
    return {
      ok: false,
      code: "UNAUTHORIZED",
      message: "Sua sessão expirou. Entre novamente para configurar a Google Agenda.",
    };
  }

  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.idempotent) headers["Idempotency-Key"] = newIdempotencyKey();

  let response: Response;
  try {
    response = await fetch(opts.path, {
      method: opts.method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    return networkError();
  }

  let payload: ApiEnvelope<T> | null = null;
  try {
    payload = (await response.json()) as ApiEnvelope<T>;
  } catch {
    payload = null;
  }

  if (!response.ok || payload?.ok !== true) {
    const code = payload && payload.ok === false ? payload.error?.code : undefined;
    return toBackendError(response.status, code);
  }
  return { ok: true, data: payload.data };
}

/* --------- Validação do payload (o servidor tipa as colunas como string) --------- */

function asStringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isCalendarState(value: unknown): value is GoogleCalendarState {
  return typeof value === "string" && (GOOGLE_CALENDAR_STATES as readonly string[]).includes(value);
}

function isCalendarMode(value: unknown): value is CalendarMode {
  return typeof value === "string" && (CALENDAR_MODES as readonly string[]).includes(value);
}

function parseStatus(raw: unknown): GoogleCalendarStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isCalendarState(r.state) || !isCalendarMode(r.mode)) return null;
  if (typeof r.professionalId !== "string") return null;
  return {
    professionalId: r.professionalId,
    state: r.state,
    googleAccountEmail: asStringOrNull(r.googleAccountEmail),
    calendarId: asStringOrNull(r.calendarId),
    calendarName: asStringOrNull(r.calendarName),
    mode: r.mode,
    lastSyncedAt: asStringOrNull(r.lastSyncedAt),
    errorMessage: asStringOrNull(r.errorMessage),
  };
}

/** GET/PATCH/POST que devolvem GoogleCalendarStatus compartilham a validação. */
async function requestStatus(opts: {
  method: ApiMethod;
  path: string;
  body?: unknown;
  idempotent?: boolean;
}): Promise<BackendResult<GoogleCalendarStatus>> {
  const result = await apiRequest<unknown>(opts);
  if (!result.ok) return result;
  const status = parseStatus(result.data);
  return status ? { ok: true, data: status } : unexpectedPayload();
}

export const googleCalendarApi = {
  getStatus(professionalId: string): Promise<BackendResult<GoogleCalendarStatus>> {
    return requestStatus({ method: "GET", path: base(professionalId) });
  },

  /**
   * `redirectTo` precisa ser URL absoluta: o servidor lê apenas o origin dela
   * para montar o redirect_uri do OAuth (z.string().url()).
   */
  async connect(
    professionalId: string,
    redirectTo: string,
    /** "assistente": o Google devolve ao /configurar, no passo do Google. */
    origem: "perfil" | "assistente" = "perfil",
  ): Promise<BackendResult<{ authorizationUrl: string }>> {
    const result = await apiRequest<unknown>({
      method: "POST",
      path: `${base(professionalId)}/connect`,
      body: { redirectTo, origem },
    });
    if (!result.ok) return result;
    const url = (result.data as { authorizationUrl?: unknown } | null)?.authorizationUrl;
    if (typeof url !== "string" || !url.startsWith("https://")) return unexpectedPayload();
    return { ok: true, data: { authorizationUrl: url } };
  },

  async listCalendars(professionalId: string): Promise<BackendResult<GoogleCalendarOption[]>> {
    const result = await apiRequest<unknown>({
      method: "GET",
      path: `${base(professionalId)}/calendars`,
    });
    if (!result.ok) return result;
    if (!Array.isArray(result.data)) return unexpectedPayload();
    const options: GoogleCalendarOption[] = [];
    for (const item of result.data) {
      if (!item || typeof item !== "object") return unexpectedPayload();
      const c = item as Record<string, unknown>;
      if (typeof c.id !== "string") return unexpectedPayload();
      options.push({
        id: c.id,
        name: typeof c.name === "string" ? c.name : c.id,
        primary: c.primary === true,
      });
    }
    return { ok: true, data: options };
  },

  selectCalendar(
    professionalId: string,
    calendarId: string,
  ): Promise<BackendResult<GoogleCalendarStatus>> {
    return requestStatus({
      method: "PATCH",
      path: `${base(professionalId)}/calendar`,
      body: { calendarId },
      idempotent: true,
    });
  },

  setMode(
    professionalId: string,
    mode: CalendarMode,
  ): Promise<BackendResult<GoogleCalendarStatus>> {
    return requestStatus({
      method: "PATCH",
      path: `${base(professionalId)}/mode`,
      body: { mode },
      idempotent: true,
    });
  },

  syncNow(professionalId: string): Promise<BackendResult<GoogleCalendarStatus>> {
    return requestStatus({
      method: "POST",
      path: `${base(professionalId)}/sync`,
      idempotent: true,
    });
  },

  async disconnect(professionalId: string): Promise<BackendResult<{ state: GoogleCalendarState }>> {
    const result = await apiRequest<unknown>({
      method: "DELETE",
      path: base(professionalId),
      idempotent: true,
    });
    if (!result.ok) return result;
    const state = (result.data as { state?: unknown } | null)?.state;
    if (!isCalendarState(state)) return unexpectedPayload();
    return { ok: true, data: { state } };
  },

  async createConnectInvite(professionalId: string): Promise<BackendResult<GoogleConnectInvite>> {
    const result = await apiRequest<unknown>({
      method: "POST",
      path: `${base(professionalId)}/invite`,
    });
    if (!result.ok) return result;
    if (!result.data || typeof result.data !== "object") return unexpectedPayload();
    const i = result.data as Record<string, unknown>;
    const validStatus = ["PENDING", "USED", "EXPIRED", "REVOKED"] as const;
    if (
      typeof i.inviteId !== "string" ||
      typeof i.url !== "string" ||
      typeof i.expiresAt !== "string" ||
      !validStatus.includes(i.status as GoogleConnectInvite["status"])
    ) {
      return unexpectedPayload();
    }
    return {
      ok: true,
      data: {
        inviteId: i.inviteId,
        url: i.url,
        expiresAt: i.expiresAt,
        status: i.status as GoogleConnectInvite["status"],
      },
    };
  },

  async revokeConnectInvite(inviteId: string): Promise<BackendResult<{ status: "REVOKED" }>> {
    const result = await apiRequest<unknown>({
      method: "DELETE",
      path: `/api/google-calendar/invites/${encodeURIComponent(inviteId)}`,
      idempotent: true,
    });
    if (!result.ok) return result;
    if ((result.data as { status?: unknown } | null)?.status !== "REVOKED") {
      return unexpectedPayload();
    }
    return { ok: true, data: { status: "REVOKED" } };
  },
};

export const GOOGLE_CALENDAR_ENDPOINTS: BackendEndpointSpec[] = [
  {
    domain: "GOOGLE_CALENDAR",
    method: "GET",
    pathProposed: "/api/professionals/:professionalId/google-calendar",
    authRequired: true,
    requestType: "{ professionalId: string }",
    responseType: "GoogleCalendarStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "NOT_CONFIGURED", "ERROR"],
    idempotencyRequired: false,
    notes: "Nunca retornar access_token/refresh_token.",
  },
  {
    domain: "GOOGLE_CALENDAR",
    method: "POST",
    pathProposed: "/api/professionals/:professionalId/google-calendar/connect",
    authRequired: true,
    requestType: "{ professionalId: string; redirectTo: string }",
    responseType: "{ authorizationUrl: string }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "NOT_CONFIGURED", "ERROR"],
    idempotencyRequired: false,
    notes: "OAuth server-side; state assinado contendo professionalId.",
  },
  {
    domain: "GOOGLE_CALENDAR",
    method: "GET",
    pathProposed: "/api/professionals/:professionalId/google-calendar/calendars",
    authRequired: true,
    requestType: "{ professionalId: string }",
    responseType: "GoogleCalendarOption[]",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "TOKEN_EXPIRED", "ERROR"],
    idempotencyRequired: false,
  },
  {
    domain: "GOOGLE_CALENDAR",
    method: "PATCH",
    pathProposed: "/api/professionals/:professionalId/google-calendar/calendar",
    authRequired: true,
    requestType: "{ professionalId: string; calendarId: string }",
    responseType: "GoogleCalendarStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "TOKEN_EXPIRED", "ERROR"],
    idempotencyRequired: true,
  },
  {
    domain: "GOOGLE_CALENDAR",
    method: "PATCH",
    pathProposed: "/api/professionals/:professionalId/google-calendar/mode",
    authRequired: true,
    requestType: "{ professionalId: string; mode: CalendarMode }",
    responseType: "GoogleCalendarStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
  },
  {
    domain: "GOOGLE_CALENDAR",
    method: "POST",
    pathProposed: "/api/professionals/:professionalId/google-calendar/sync",
    authRequired: true,
    requestType: "{ professionalId: string }",
    responseType: "GoogleCalendarStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "TOKEN_EXPIRED", "RATE_LIMITED", "ERROR"],
    idempotencyRequired: true,
    notes: "Sincronização deve ser segura para repetição (janela deslizante).",
  },
  {
    domain: "GOOGLE_CALENDAR",
    method: "DELETE",
    pathProposed: "/api/professionals/:professionalId/google-calendar",
    authRequired: true,
    requestType: "{ professionalId: string }",
    responseType: "{ state: 'DISCONNECTED' }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
    notes: "Revogar token no Google e apagar credenciais criptografadas.",
  },
  {
    domain: "GOOGLE_CALENDAR",
    method: "POST",
    pathProposed: "/api/professionals/:professionalId/google-calendar/invite",
    authRequired: true,
    requestType: "{ professionalId: string }",
    responseType: "GoogleConnectInvite",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "RATE_LIMITED", "ERROR"],
    idempotencyRequired: false,
    notes:
      "Profissional SEM login DZ23. Link temporário e de uso único, vinculado ao professionalId. Não cria usuário nem membership.",
  },
  {
    domain: "GOOGLE_CALENDAR",
    method: "DELETE",
    pathProposed: "/api/google-calendar/invites/:inviteId",
    authRequired: true,
    requestType: "{ inviteId: string }",
    responseType: "{ status: 'REVOKED' }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
  },
  {
    domain: "GOOGLE_CALENDAR",
    method: "GET",
    pathProposed: "/api/professionals/:professionalId/google-calendar/busy",
    authRequired: true,
    requestType: "{ professionalId: string; from: string; to: string }",
    responseType: "GoogleBusyBlock[]",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "TOKEN_EXPIRED", "ERROR"],
    idempotencyRequired: false,
    notes:
      "PRIVACIDADE: retornar apenas start/end. Proibido título, descrição, local e participantes.",
  },
];
