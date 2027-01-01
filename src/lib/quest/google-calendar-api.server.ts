import { ehProducao, lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
/**
 * Backend Google Calendar (missão Quest §2–§6).
 *
 * - OAuth 100% server-side; tokens criptografados (Vault master key) — nunca
 *   retornam access_token/refresh_token/client_secret ao browser (§4).
 * - Convite para profissional SEM login DZ23: CSPRNG single-use + expiração +
 *   binding tenant/profissional (§3).
 * - Scopes mínimos de Calendar (§4).
 * - Busy retorna apenas start/end (§5, privacidade).
 */
import { createHmac, randomBytes } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { podeConectarGoogleDoProfissional } from "@/lib/google/quem-conecta-google.server";

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do
// Supabase. Client sem tipagem para as tabelas novas — o contrato de
// colunas é garantido pela migration + rehearsal.

import {
  decryptSecret,
  encryptSecret,
  generateInviteToken,
  hashInviteToken,
  timingSafeEqualStr,
} from "../infra/secrets.server";

/**
 * Um consentimento só para Agenda E Contatos: o dono conecta uma vez e o Brizu
 * já marca os horários na agenda dele e salva os clientes nos contatos.
 */
export const GOOGLE_CONTACTS_SCOPE = "https://www.googleapis.com/auth/contacts";
export const GOOGLE_CALENDAR_SCOPES = `openid email https://www.googleapis.com/auth/calendar.events ${GOOGLE_CONTACTS_SCOPE}`;

/** Quem iniciou o OAuth: profissional logado, convite sem login, ou o assistente /configurar. */
type OAuthKind = "pro" | "invite" | "wiz";
const STATE_TTL_MS = 10 * 60 * 1000;
export const OAUTH_STATE_COOKIE = "dz23_gcal_oauth";
const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

export type CalendarMode = "DZ23_ONLY" | "GOOGLE_SYNC" | "GOOGLE_PRIMARY_AVAILABILITY";

export function getGoogleEnv(): {
  clientId: string | null;
  clientSecret: string | null;
  redirectUri: string | null;
} {
  return {
    clientId: lerAmbiente("GOOGLE_CLIENT_ID") || lerAmbiente("GOOGLE_OAUTH_CLIENT_ID") || null,
    clientSecret:
      lerAmbiente("GOOGLE_CLIENT_SECRET") || lerAmbiente("GOOGLE_OAUTH_CLIENT_SECRET") || null,
    redirectUri: lerAmbiente("GOOGLE_REDIRECT_URI") || null,
  };
}

/* ----------------------------- OAuth state ----------------------------- */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Marca do campo "quem iniciou" no convite: lá não há usuário logado. */
const SEM_INICIADOR = "-";

/**
 * state = kind.refId.timestamp.nonce.iniciador.hmac — assinado, preso ao
 * navegador iniciador (cookie com o nonce) e ao USUÁRIO que iniciou: em
 * "pro"/"wiz" o iniciador é o id dele (o callback reconfere que ele ainda pode
 * gerir a agenda do profissional); no convite é "-" (o profissional não tem login).
 */
export function signOAuthState(kind: OAuthKind, refId: string, iniciador?: string): string {
  const { clientSecret } = getGoogleEnv();
  if (!clientSecret) throw new Error("google_oauth_not_configured");
  const quem = kind === "invite" ? SEM_INICIADOR : (iniciador ?? "");
  if (kind === "invite" ? iniciador !== undefined : !UUID_RE.test(quem)) {
    throw new Error("google_oauth_iniciador_invalido");
  }
  const ts = Date.now().toString();
  const nonce = randomBytes(24).toString("hex");
  const sig = createHmac("sha256", clientSecret)
    .update(`${kind}.${refId}.${ts}.${nonce}.${quem}`)
    .digest("hex")
    .slice(0, 32);
  return `${kind}.${refId}.${ts}.${nonce}.${quem}.${sig}`;
}

/**
 * O que pode ir para o log quando a troca do código no Google falha: o status
 * HTTP, o campo `error` (só se for um código simples, como "invalid_grant") e
 * um id de correlação. O corpo bruto, o `error_description` e o resto ficam
 * fora: podem trazer código de autorização, token ou e-mail.
 */
export async function resumoErroTokenGoogle(
  res: Response,
): Promise<{ status: number; erro: string; correlacao: string }> {
  let erro = "desconhecido";
  try {
    const corpo = (await res.json()) as { error?: unknown } | null;
    if (typeof corpo?.error === "string" && /^[a-z_]{1,64}$/.test(corpo.error)) erro = corpo.error;
  } catch {
    erro = "corpo_ilegivel";
  }
  return { status: res.status, erro, correlacao: randomBytes(8).toString("hex") };
}

function verifyOAuthState(state: string): {
  ok: boolean;
  kind?: OAuthKind;
  refId?: string;
  nonce?: string;
  iniciador?: string | null;
} {
  const { clientSecret } = getGoogleEnv();
  if (!clientSecret) return { ok: false };
  const parts = state.split(".");
  if (parts.length !== 6) return { ok: false };
  const [kind, refId, ts, nonce, quem, sig] = parts;
  if (kind !== "pro" && kind !== "invite" && kind !== "wiz") return { ok: false };
  if (!/^[a-f0-9]{48}$/.test(nonce)) return { ok: false };
  // convite: sempre sem iniciador; pro/wiz: sempre um usuário
  if (kind === "invite" ? quem !== SEM_INICIADOR : !UUID_RE.test(quem)) return { ok: false };
  const expected = createHmac("sha256", clientSecret)
    .update(`${kind}.${refId}.${ts}.${nonce}.${quem}`)
    .digest("hex")
    .slice(0, 32);
  if (!timingSafeEqualStr(sig, expected)) return { ok: false };
  const age = Date.now() - Number.parseInt(ts, 10);
  if (!Number.isFinite(age) || age < 0 || age > STATE_TTL_MS) return { ok: false };
  return { ok: true, kind, refId, nonce, iniciador: quem === SEM_INICIADOR ? null : quem };
}

export function verifyOAuthStateCookie(
  state: string,
  cookieValue?: string,
): {
  ok: boolean;
  kind?: OAuthKind;
  refId?: string;
  iniciador?: string | null;
} {
  const verified = verifyOAuthState(state);
  if (!verified.ok || !verified.kind || !verified.refId || !verified.nonce || !cookieValue) {
    return { ok: false };
  }
  if (!timingSafeEqualStr(verified.nonce, cookieValue)) return { ok: false };
  return {
    ok: true,
    kind: verified.kind,
    refId: verified.refId,
    iniciador: verified.iniciador ?? null,
  };
}

/**
 * No retorno do Google, ANTES de gravar o token: quem iniciou o fluxo ainda
 * pode conectar a agenda deste profissional? A mesma regra das rotas
 * (podeConectarGoogleDoProfissional): o próprio profissional ou o dono/admin
 * da loja dele, sem o gerente. Convite não tem usuário (o link de uso único é
 * a autorização). Falha de banco = negado (falha fechada).
 */
export async function iniciadorAindaPodeConectar(v: {
  kind?: OAuthKind;
  refId?: string;
  iniciador?: string | null;
}): Promise<boolean> {
  if (v.kind === "invite") return v.iniciador === null;
  if (!v.refId || !v.iniciador || !UUID_RE.test(v.iniciador)) return false;
  const decisao = await podeConectarGoogleDoProfissional(supabaseAdmin, v.iniciador, v.refId);
  if (!decisao.ok && decisao.motivo === "erro") {
    logger.warn("[gcal] reconferência de quem iniciou falhou no banco", {
      extra: { codigo: decisao.codigo },
    });
  }
  return decisao.ok;
}

/**
 * Um cookie POR fluxo de conexão (nome derivado do nonce do state): duas abas
 * conectando ao mesmo tempo não apagam o comprovante uma da outra. Cada
 * cookie vence em 10 min.
 */
export function nomeCookieOAuth(state: string | null): string {
  const nonce = state?.split(".")[3] ?? "";
  return /^[a-f0-9]{48}$/.test(nonce)
    ? `${OAUTH_STATE_COOKIE}_${nonce.slice(0, 16)}`
    : OAUTH_STATE_COOKIE;
}

export function oauthStateCookieOptions() {
  return {
    httpOnly: true,
    secure: ehProducao(),
    sameSite: "lax" as const,
    path: "/",
    maxAge: Math.floor(STATE_TTL_MS / 1000),
  };
}

export function buildAuthorizationUrl(state: string, origin: string): string {
  const { clientId } = getGoogleEnv();
  if (!clientId) throw new Error("google_oauth_not_configured");
  const redirect = redirectUriGoogle(origemGoogleConfiavel(origin));
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: "code",
    scope: GOOGLE_CALENDAR_SCOPES,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/* --------------------------- Tokens por profissional --------------------------- */

type CalendarTokenRow = {
  professional_id: string;
  access_token: string | null;
  refresh_token: string | null;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  expires_at: string | null;
  calendar_id: string | null;
  calendar_name?: string | null;
  mode?: string | null;
  state?: string | null;
  last_synced_at?: string | null;
  error_message?: string | null;
  email: string | null;
  scope?: string | null;
  gcal_channel_id: string | null;
  gcal_resource_id: string | null;
  gcal_expiration: string | null;
};

/** Modo estrito: erro de banco ou falha temporária do Google LANÇA erro
 * (em vez de parecer "sem token"), para a fila tentar de novo. */
export class ErroTemporarioToken extends Error {
  constructor(motivo: string) {
    super(`google_token_temporario:${motivo}`);
    this.name = "ErroTemporarioToken";
  }
}

export async function getCalendarTokenRow(
  professionalId: string,
  opcoes: { estrito?: boolean; signal?: AbortSignal } = {},
): Promise<CalendarTokenRow | null> {
  // Tipos gerados do rehearsal (migration 216+218): query 100% tipada.
  const consulta = supabaseAdmin
    .from("professional_calendar_tokens")
    .select("*")
    .eq("professional_id", professionalId)
    .eq("provider", "google");
  const { data, error } = await (opcoes.signal
    ? consulta.abortSignal(opcoes.signal).maybeSingle()
    : consulta.maybeSingle());
  if (error && opcoes.estrito) throw new ErroTemporarioToken("leitura");
  return data ?? null;
}

/** Access token válido: usa o atual ou renova via refresh_token criptografado. */
export async function getValidAccessToken(
  professionalId: string,
  opcoes: { estrito?: boolean; conexao?: string; signal?: AbortSignal } = {},
): Promise<string | null> {
  const row = await getCalendarTokenRow(professionalId, opcoes);
  if (!row) {
    // Quem já leu a conexão e agora não acha a linha viu uma desconexão no meio:
    // isso não prova token inválido (não pede reconexão), é mudança concorrente.
    if (opcoes.conexao !== undefined) throw new ErroTemporarioToken("conexao_mudou");
    return null;
  }
  // Quem já leu a conexão (ex.: Contatos) exige que o token seja DESSA
  // conexão. Se ela foi trocada no meio (reconectou outra conta), não usa.
  if (opcoes.conexao !== undefined && row.refresh_token_enc !== opcoes.conexao) {
    throw new ErroTemporarioToken("conexao_mudou");
  }
  // Desconexão em andamento: nenhuma escrita nova no Google (Agenda ou
  // Contatos) sai depois do clique em Desconectar.
  if (row.state === "DISCONNECTING") {
    if (opcoes.estrito) throw new ErroTemporarioToken("desconectando");
    return null;
  }

  const refreshToken = await decryptSecret(row.refresh_token_enc);
  const accessTokenPlain = row.access_token_enc
    ? await decryptSecret(row.access_token_enc)
    : row.access_token;

  const expiresAt = row.expires_at ? new Date(row.expires_at).getTime() : 0;
  if (accessTokenPlain && expiresAt - Date.now() > 60_000) return accessTokenPlain;
  if (!refreshToken) return null;

  const { clientId, clientSecret } = getGoogleEnv();
  if (!clientId || !clientSecret) {
    // Falta de configuração do servidor não é token inválido do dono.
    if (opcoes.estrito) throw new ErroTemporarioToken("sem_configuracao");
    return null;
  }

  // Prazo de 10 s: um Google pendurado nunca prende o processador da fila.
  let res: Response;
  try {
    res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }).toString(),
      // 10 s próprios e, se houver, o prazo de quem chama (o que vencer primeiro)
      signal: opcoes.signal
        ? AbortSignal.any([AbortSignal.timeout(10_000), opcoes.signal])
        : AbortSignal.timeout(10_000),
    });
  } catch {
    if (opcoes.estrito) throw new ErroTemporarioToken("renovar_rede");
    return null;
  }
  if (!res.ok) {
    // Google fora do ar / limite: NÃO é token vencido — nunca marca a conexão
    // como vencida por isso (nos dois modos). Estrito tenta depois; o outro
    // só fica sem token desta vez.
    if (res.status === 429 || res.status >= 500) {
      if (opcoes.estrito) throw new ErroTemporarioToken(`renovar_${res.status}`);
      return null;
    }
    // Só "invalid_grant" quer dizer chave vencida/revogada pela dona. Outros
    // erros (invalid_client, unauthorized_client...) são configuração do
    // servidor: nunca marcam todas as conexões como vencidas.
    const motivo = ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
    if (motivo !== "invalid_grant") {
      if (opcoes.estrito) throw new ErroTemporarioToken(`renovar_${motivo ?? res.status}`);
      return null;
    }
    const { data: marcada, error: errMarcar } = await supabaseAdmin
      .from("professional_calendar_tokens")
      .update({
        state: "TOKEN_EXPIRED",
        error_message: "refresh_failed",
        updated_at: new Date().toISOString(),
      })
      .eq("professional_id", professionalId)
      .eq("provider", "google")
      // Só a MESMA conexão lida acima: uma reconexão feita no meio não cai.
      .eq("refresh_token_enc", row.refresh_token_enc as string)
      // nem sobrescreve uma desconexão em andamento
      .neq("state", "DISCONNECTING")
      .select("professional_id");
    // Estrito: só confirma "token inválido" se marcou ESTA conexão; erro de
    // banco ou reconexão no meio (0 linhas) = tentar de novo.
    if (opcoes.estrito && (errMarcar || !marcada?.length)) {
      throw new ErroTemporarioToken("marcar_vencido");
    }
    return null;
  }
  const tok = (await res.json()) as { access_token: string; expires_in?: number };
  const expiresAtIso = new Date(Date.now() + (tok.expires_in ?? 3600) * 1000).toISOString();
  const { data: gravado, error: errGravar } = await supabaseAdmin
    .from("professional_calendar_tokens")
    .update({
      access_token_enc: await encryptSecret(tok.access_token),
      access_token: null, // plaintext nunca mais persiste (§4)
      expires_at: expiresAtIso,
      state: "CONNECTED",
      error_message: null,
      updated_at: new Date().toISOString(),
    })
    .eq("professional_id", professionalId)
    .eq("provider", "google")
    // Só a MESMA conexão lida acima: não grava token antigo sobre reconexão nova.
    .eq("refresh_token_enc", row.refresh_token_enc as string)
    // Nunca reabre uma desconexão em andamento (DISCONNECTING → CONNECTED).
    .neq("state", "DISCONNECTING")
    .select("professional_id");
  // Só usa o token novo depois de confirmar que ficou salvo na MESMA conexão
  // ainda ativa; senão (desconectando, reconectou, erro de banco) descarta.
  if (errGravar || !gravado?.length) {
    if (opcoes.estrito) throw new ErroTemporarioToken("gravar_renovado");
    return null;
  }
  return tok.access_token;
}

/** Grava tokens do code exchange (já criptografados). */
/**
 * Inicia uma tentativa de conectar o Google: assina o state e grava o nonce
 * como a ÚLTIMA tentativa do profissional. Só o retorno dessa tentativa pode
 * gravar a conexão (abas/cliques simultâneos não se sobrescrevem fora de ordem).
 */
export async function iniciarOAuthGoogle(
  kind: "pro" | "wiz",
  professionalId: string,
  iniciador: string,
): Promise<string> {
  const state = signOAuthState(kind, professionalId, iniciador);
  const { error } = await supabaseAdmin.rpc("brizu_registrar_tentativa_google", {
    p_professional: professionalId,
    p_nonce: state.split(".")[3],
  });
  if (error) throw new Error("google_oauth_tentativa_falhou");
  return state;
}

export async function storeGoogleTokens(params: {
  professionalId: string;
  /** nonce do state assinado desta tentativa (4º campo do state) */
  tentativa: string;
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number | null;
  scope: string | null;
  email: string | null;
}): Promise<void> {
  // Tudo numa função atômica do banco (brizu_gravar_conexao_google):
  //  - só a ÚLTIMA tentativa iniciada grava (retorno antigo = "obsoleta");
  //  - sem refresh token novo, só reaproveita o anterior se for a MESMA conta
  //    Google (mesmo e-mail), sob trava da linha — trocar de conta sem
  //    refresh token deixaria a renovação usando a conta anterior.
  const { data, error } = await supabaseAdmin.rpc("brizu_gravar_conexao_google", {
    p_professional: params.professionalId,
    p_nonce: params.tentativa,
    p_access_enc: await encryptSecret(params.accessToken),
    p_refresh_enc: params.refreshToken ? await encryptSecret(params.refreshToken) : null,
    p_expires_at: params.expiresIn
      ? new Date(Date.now() + params.expiresIn * 1000).toISOString()
      : null,
    p_scope: params.scope,
    p_email: params.email,
  } as never);
  if (error) throw new Error(`calendar_token_store_failed:${error.code ?? "unknown"}`);
  if (data === "ok") return;
  // "obsoleta" e "sem_refresh_token": a tela pede para conectar de novo.
  if (data === "obsoleta" || data === "sem_refresh_token" || data === "sem_email") {
    throw new Error(`calendar_token_store_failed:${data}`);
  }
  // Resposta inesperada: falha do servidor (não pede para reconectar à toa).
  throw new Error("calendar_token_store_failed:resposta_inesperada");
}

/* ------------------------------ Status shape ------------------------------ */

export async function getGoogleCalendarStatus(professionalId: string) {
  const row = await getCalendarTokenRow(professionalId);
  if (!row) {
    return {
      professionalId,
      state: "NOT_CONNECTED",
      googleAccountEmail: null,
      calendarId: null,
      calendarName: null,
      mode: "GOOGLE_SYNC",
      lastSyncedAt: null,
      errorMessage: null,
    };
  }
  return {
    professionalId,
    state: row.state || "CONNECTED",
    googleAccountEmail: row.email,
    calendarId: row.calendar_id,
    calendarName: row.calendar_name ?? null,
    mode: (row.mode as CalendarMode) || "GOOGLE_SYNC",
    lastSyncedAt: row.last_synced_at ?? null,
    errorMessage: row.error_message ?? null,
  };
}

/* --------------------------- Calendários e busy --------------------------- */

/**
 * Calendários graváveis da conta Google conectada. Estrito (com `conexao`):
 * TOKEN_EXPIRED só quando a reconexão é de fato necessária (sem refresh token
 * ou invalid_grant confirmado); configuração, rede, banco ou conexão trocada no
 * meio lançam ErroTemporarioToken.
 *
 * A lista vem em páginas (`nextPageToken`): segue até o fim, com teto de
 * páginas, prazo por página e prazo total. Lista incompleta nunca é devolvida
 * — um calendário legítimo da página seguinte viraria "calendário inválido".
 */
export const CALENDARIOS_MAX_PAGINAS = 10;
/**
 * Prazo de cada página e da listagem inteira. O total evita que uma rota fique
 * pendurada por minutos (10 páginas × 10 s): estourou, é falha temporária no
 * estrito (repetir resolve), nunca lista parcial.
 */
export const CALENDARIOS_PRAZO_PAGINA_MS = 10_000;
export const CALENDARIOS_PRAZO_TOTAL_MS = 30_000;

export async function listGoogleCalendars(
  professionalId: string,
  opcoes: { estrito?: boolean; conexao?: string } = {},
) {
  const accessToken = await getValidAccessToken(professionalId, opcoes);
  if (!accessToken) throw new Error("TOKEN_EXPIRED");
  // Não deu para ler a lista inteira: no estrito é falha temporária (nunca
  // INVALID_CALENDAR); fora dele, o erro genérico de antes.
  const incompleta = (motivo: string): never => {
    if (opcoes.estrito) throw new ErroTemporarioToken(`listar_${motivo}`);
    throw new Error("ERROR");
  };
  const prazoTotal = AbortSignal.timeout(CALENDARIOS_PRAZO_TOTAL_MS);
  const calendarios: Array<{ id: string; name: string; primary: boolean }> = [];
  const vistos = new Set<string>();
  const tokensVistos = new Set<string>();
  let pageToken: string | undefined;
  for (let pagina = 0; pagina < CALENDARIOS_MAX_PAGINAS; pagina++) {
    const url = new URL("https://www.googleapis.com/calendar/v3/users/me/calendarList");
    url.searchParams.set("minAccessRole", "writer");
    url.searchParams.set("maxResults", "250");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    let res: Response;
    let body: { kind?: unknown; items?: unknown; nextPageToken?: unknown } | null;
    try {
      res = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
        // prazo da página E da listagem inteira
        signal: AbortSignal.any([AbortSignal.timeout(CALENDARIOS_PRAZO_PAGINA_MS), prazoTotal]),
      });
      if (res.status === 401) throw new Error("TOKEN_EXPIRED");
      if (!res.ok) return incompleta(String(res.status));
      body = (await res.json().catch(() => null)) as typeof body;
    } catch (erro) {
      // 401 e a classificação acima seguem como estão; rede, prazo e corpo
      // cortado viram falha da listagem (temporária no estrito)
      if (erro instanceof ErroTemporarioToken) throw erro;
      if (erro instanceof Error && (erro.message === "TOKEN_EXPIRED" || erro.message === "ERROR"))
        throw erro;
      const nome = erro instanceof Error || erro instanceof DOMException ? erro.name : "";
      const motivo = prazoTotal.aborted
        ? "prazo_total"
        : nome === "TimeoutError" || nome === "AbortError"
          ? "prazo_pagina"
          : "rede";
      // registra a causa (só o tipo do erro, sem conteúdo) antes de classificar
      logger.warn("[gcal] listagem de calendarios incompleta", {
        extra: { professionalId, motivo, erro: nome || typeof erro },
      });
      return incompleta(motivo);
    }
    if (
      !body ||
      body.kind !== "calendar#calendarList" ||
      (body.items !== undefined && !Array.isArray(body.items))
    ) {
      return incompleta("resposta_invalida");
    }
    for (const item of (body.items ?? []) as Array<{
      id?: unknown;
      summary?: unknown;
      primary?: unknown;
    } | null>) {
      // item malformado: a lista não é confiável (não descarta em silêncio)
      if (!item || typeof item.id !== "string" || !item.id) return incompleta("resposta_invalida");
      if (vistos.has(item.id)) continue;
      vistos.add(item.id);
      calendarios.push({
        id: item.id,
        name: typeof item.summary === "string" ? item.summary : item.id,
        primary: item.primary === true,
      });
    }
    const proximo = body.nextPageToken;
    if (proximo === undefined || proximo === null || proximo === "") {
      // A listagem pode ter levado vários segundos: confere que a conexão lida
      // no início ainda é a mesma (a lista é da conta dessa conexão).
      if (opcoes.conexao !== undefined) {
        const agora = await getCalendarTokenRow(professionalId, opcoes);
        if (
          !agora ||
          agora.refresh_token_enc !== opcoes.conexao ||
          agora.state === "DISCONNECTING"
        ) {
          return incompleta("conexao_mudou");
        }
      }
      return calendarios;
    }
    if (typeof proximo !== "string" || proximo.length > 2048 || tokensVistos.has(proximo)) {
      return incompleta("pagina_invalida");
    }
    tokensVistos.add(proximo);
    pageToken = proximo;
  }
  // bateu no teto e ainda havia próxima página
  return incompleta("limite_paginas");
}

export async function markGoogleCalendarSynced(professionalId: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("professional_calendar_tokens")
    .update({
      state: "CONNECTED",
      last_synced_at: new Date().toISOString(),
      error_message: null,
      updated_at: new Date().toISOString(),
    })
    .eq("professional_id", professionalId)
    .eq("provider", "google")
    // nunca reabre uma desconexão em andamento (DISCONNECTING -> CONNECTED)
    .neq("state", "DISCONNECTING");
  if (error) throw new Error("calendar_sync_state_failed");
}

/** PRIVACIDADE (§5): somente start/end — nunca título/local/participantes. */
export async function fetchGoogleBusy(
  professionalId: string,
  from: string,
  to: string,
  signal?: AbortSignal,
) {
  const row = await getCalendarTokenRow(professionalId, { signal });
  if (!row || row.mode === "DZ23_ONLY") return [];
  const accessToken = await getValidAccessToken(professionalId, { signal });
  if (!accessToken) throw new Error("TOKEN_EXPIRED");
  const calendarId = row.calendar_id || "primary";
  const res = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      timeMin: from,
      timeMax: to,
      timeZone: "UTC",
      items: [{ id: calendarId }],
    }),
  });
  if (!res.ok) throw new Error(res.status === 401 ? "TOKEN_EXPIRED" : "ERROR");
  const body = (await res.json()) as {
    calendars?: Record<string, { busy?: Array<{ start: string; end: string }> }>;
  };
  const busy = body.calendars?.[calendarId]?.busy ?? [];
  return busy.map((b) => ({ start: b.start, end: b.end, source: "GOOGLE" as const }));
}

/* ------------------------------ Disconnect ------------------------------ */

/** Uma reconexão gravou outra conta durante a desconexão: a nova fica intacta. */
export class ErroConexaoGoogleMudou extends Error {
  constructor() {
    super("google_conexao_mudou_ao_desconectar");
    this.name = "ErroConexaoGoogleMudou";
  }
}

/** O Google não confirmou a revogação: nada foi apagado, a pessoa tenta de novo. */
export class ErroRevogacaoGoogle extends Error {
  constructor(motivo: string) {
    super(`google_revogacao_falhou:${motivo}`);
    this.name = "ErroRevogacaoGoogle";
  }
}

/**
 * Desconecta: REVOGA no Google e só então apaga as chaves e os períodos
 * ocupados. Se o Google não confirmar (rede, 429, 5xx, outra recusa), lança
 * ErroRevogacaoGoogle e NÃO apaga nada — apagar a chave sem revogar deixaria o
 * acesso ativo no Google sem o Brizu conseguir revogar depois.
 *
 * Revoga o refresh token (o de longa duração; revogá-lo encerra o acesso
 * inteiro). "invalid_token" (400) = já não vale no Google: pode apagar.
 */
/**
 * Registra um envio ao Google (Agenda ou Contatos) ANTES de enviar. Só registra
 * se a conexão ainda está CONNECTED com a mesma chave; devolve null caso
 * contrário (não envie). A desconexão espera os envios registrados terminarem
 * antes de revogar, então nada sai depois do clique em Desconectar.
 */
export async function iniciarEnvioGoogle(
  professionalId: string,
  conexao: string | null,
): Promise<string | null> {
  const { data, error } = await supabaseAdmin.rpc(
    "brizu_iniciar_envio_google" as never,
    {
      p_professional: professionalId,
      p_refresh_enc: conexao,
    } as never,
  );
  if (error) throw new ErroTemporarioToken("iniciar_envio");
  return typeof data === "string" ? data : null;
}

export async function terminarEnvioGoogle(id: string): Promise<void> {
  // Melhor esforço: se falhar, o registro deixa de contar sozinho em 600 s.
  await supabaseAdmin.rpc("brizu_terminar_envio_google", { p_id: id });
}

/** Espera os envios em andamento terminarem (até 90 s; a importação da agenda é a mais longa). */
async function esperarEnviosGoogle(professionalId: string): Promise<void> {
  const limite = Date.now() + 90_000;
  while (Date.now() < limite) {
    const { data, error } = await supabaseAdmin.rpc("brizu_envios_google_em_voo", {
      p_professional: professionalId,
    });
    if (error) throw new ErroRevogacaoGoogle("esperar_envios");
    if (!data) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new ErroRevogacaoGoogle("envios_em_andamento");
}

export async function revogarNoGoogle(token: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new ErroRevogacaoGoogle("rede");
  }
  if (!res.ok) {
    const corpo = (await res.json().catch(() => null)) as { error?: string } | null;
    // "invalid_token" (400) = já não vale no Google: pode seguir.
    const jaInvalido = res.status === 400 && corpo?.error === "invalid_token";
    if (!jaInvalido) throw new ErroRevogacaoGoogle(String(res.status));
  }
}

export async function disconnectGoogleCalendar(professionalId: string): Promise<void> {
  const row = await getCalendarTokenRow(professionalId, { estrito: true });
  if (row) {
    const refreshToken = await decryptSecret(row.refresh_token_enc);
    const accessToken = await decryptSecret(row.access_token_enc);
    // QUALQUER chave guardada que não abre (configuração do servidor) impede
    // a limpeza: não dá para garantir a revogação agora.
    if ((row.refresh_token_enc && !refreshToken) || (row.access_token_enc && !accessToken)) {
      throw new ErroRevogacaoGoogle("chave_ilegivel");
    }
    // Barreira: ANTES de revogar, a conexão vira DISCONNECTING. Toda
    // sincronização confere "CONNECTED + mesma chave" logo antes de enviar ao
    // Google, então nada novo é escrito depois do clique em Desconectar.
    const { data: marcada, error: errMarca } = await supabaseAdmin.rpc(
      "brizu_marcar_desconectando_google" as never,
      { p_professional: professionalId, p_refresh_enc: row.refresh_token_enc } as never,
    );
    if (errMarca) throw new ErroRevogacaoGoogle("barreira");
    if (marcada !== true) throw new ErroConexaoGoogleMudou();
    try {
      // Depois da marca nenhum envio novo começa; espera os que já começaram.
      await esperarEnviosGoogle(professionalId);
      // O refresh token é o de longa duração: revogá-lo encerra o acesso inteiro.
      const toRevoke = refreshToken ?? accessToken;
      if (toRevoke) await revogarNoGoogle(toRevoke);
    } catch (e) {
      // Google não confirmou: a conexão volta a funcionar como antes.
      await supabaseAdmin.rpc(
        "brizu_cancelar_desconexao_google" as never,
        { p_professional: professionalId, p_refresh_enc: row.refresh_token_enc } as never,
      );
      throw e;
    }
  }
  // Apaga a conexão lida e os períodos ocupados numa transação só (tudo ou
  // nada). Sem conexão, só limpa os períodos que sobraram: repetir é seguro.
  const { data, error } = await supabaseAdmin.rpc(
    "brizu_desconectar_google" as never,
    {
      p_professional: professionalId,
      p_refresh_enc: row?.refresh_token_enc ?? null,
      // mesma conta reconectada no meio: o banco marca a nova para reconectar
      p_email: row?.email ?? null,
    } as never,
  );
  if (error) throw new Error("google_desconectar_falhou");
  if (data === "mudou") throw new ErroConexaoGoogleMudou();
  if (data !== "ok") throw new Error("google_desconectar_falhou");
}

/* --------------------------- Convites sem login (§3) --------------------------- */

export async function createGoogleConnectInvite(params: {
  shopId: string;
  professionalId: string;
  createdBy: string;
  origin: string;
}) {
  const { token, tokenHash } = generateInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
  const { data, error } = await supabaseAdmin
    .from("google_connect_invites")
    .insert({
      shop_id: params.shopId,
      professional_id: params.professionalId,
      token_hash: tokenHash,
      created_by: params.createdBy,
      status: "PENDING",
      expires_at: expiresAt,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error("invite_create_failed");
  return {
    inviteId: (data as { id: string }).id,
    url: `${params.origin}/api/public/google-calendar/invite?t=${token}`,
    expiresAt,
    status: "PENDING" as const,
  };
}

/** Consome convite (single-use). Retorna o professional vinculado ou null. */
/**
 * Clique no convite (uso único): abre a tentativa de OAuth ligada ao convite
 * e devolve o state assinado, ou null se o convite não vale (usado, vencido,
 * revogado).
 *
 * O convite NÃO é gasto aqui: brizu_aceitar_convite_google só valida (com o
 * convite travado) e registra a tentativa; o convite é gasto dentro de
 * brizu_gravar_conexao_google, quando a conexão é gravada de verdade. Assim
 * cancelar no Google ou uma falha no meio não queima o link. Erro de banco
 * LANÇA (a rota responde 503 e a pessoa tenta o mesmo link de novo).
 */
export async function aceitarConviteGoogle(
  token: string,
): Promise<{ professionalId: string; state: string } | null> {
  if (!token || token.length > 200) return null;
  const tokenHash = hashInviteToken(token);
  const { data, error } = await supabaseAdmin
    .from("google_connect_invites")
    .select("professional_id, status")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (error) throw new Error("google_convite_leitura_falhou");
  const convite = data as { professional_id: string; status: string } | null;
  if (!convite || convite.status !== "PENDING") return null;

  const state = signOAuthState("invite", convite.professional_id);
  const { data: aceito, error: errAceite } = await supabaseAdmin.rpc(
    "brizu_aceitar_convite_google",
    {
      p_token_hash: tokenHash,
      p_professional: convite.professional_id,
      p_nonce: state.split(".")[3],
    },
  );
  if (errAceite) throw new Error("google_convite_aceite_falhou");
  if (aceito !== convite.professional_id) return null;
  return { professionalId: convite.professional_id, state };
}

export async function revokeGoogleConnectInvite(inviteId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from("google_connect_invites")
    .update({ status: "REVOKED" })
    .eq("id", inviteId)
    .eq("status", "PENDING")
    .select("id")
    .maybeSingle();
  return !!data;
}

function origemDe(valor: string | null | undefined): string | null {
  if (!valor) return null;
  try {
    const u = new URL(valor.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** Endereço oficial do site (configuração do servidor; nunca o Host da requisição). */
function origemOficial(): string {
  return (
    origemDe(lerAmbiente("GOOGLE_REDIRECT_URI")) ??
    origemDe(lerAmbiente("PUBLIC_SITE_URL")) ??
    origemDe(lerAmbiente("SITE_ORIGIN")) ??
    "https://brizu.com.br"
  );
}

/**
 * Origem usada nos endereços do OAuth (redirect_uri e volta ao site). Aceita a
 * candidata só se estiver na lista do servidor; senão usa a origem oficial.
 * Assim um Host forjado ou um `redirectTo` de terceiro nunca vira redirect.
 * Fora de produção, localhost também vale (desenvolvimento no PC).
 */
export function origemGoogleConfiavel(candidata: string | null | undefined): string {
  const permitidas = new Set(
    [
      origemOficial(),
      "https://brizu.com.br",
      "https://www.brizu.com.br",
      origemDe(lerAmbiente("PUBLIC_SITE_URL")),
      origemDe(lerAmbiente("PUBLIC_APP_URL")),
      origemDe(lerAmbiente("SITE_ORIGIN")),
    ].filter((o): o is string => !!o),
  );
  const o = origemDe(candidata);
  if (o && permitidas.has(o)) return o;
  if (o && !ehProducao()) {
    const host = new URL(o).hostname;
    if (host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost")) return o;
  }
  return origemOficial();
}

/** redirect_uri do callback principal — o MESMO no authorize e na troca do código. */
function redirectUriGoogle(origin: string): string {
  return getGoogleEnv().redirectUri || `${origin}/auth/callback/google-calendar`;
}

/**
 * redirect_uri na troca do código: tem de ser EXATAMENTE o endereço para onde
 * o Google devolveu (o que foi pedido no authorize). Cada retorno passa o
 * próprio caminho: se GOOGLE_REDIRECT_URI aponta para ele, usa o valor
 * configurado; senão, a origem confiável + o caminho deste retorno.
 */
export function redirectUriDoRetorno(origin: string, caminho: string): string {
  const configurado = getGoogleEnv().redirectUri;
  if (configurado) {
    try {
      if (new URL(configurado).pathname === caminho) return configurado;
    } catch {
      /* valor inválido: cai no padrão */
    }
  }
  return `${origin}${caminho}`;
}

/**
 * Para onde o Google devolve a pessoa. Só volta ao assistente se o `state`
 * tiver assinatura válida E bater com o cookie deste navegador (prova de que
 * foi ele quem iniciou): "wiz" volta ao /configurar no passo do Google;
 * qualquer outro caso vai ao perfil do profissional. Nunca usa endereço vindo
 * do navegador.
 */
export function destinoDoRetornoGoogle(
  origin: string,
  state: string | null,
  cookie: string | undefined,
): string {
  const v = state ? verifyOAuthStateCookie(state, cookie) : { ok: false as const };
  if (v.ok && v.kind === "wiz") return `${origin}/configurar?passo=google`;
  return `${origin}/professional/perfil`;
}

/**
 * Ao conectar o Google: põe na fila os clientes que já existiam na loja para
 * irem aos Contatos. O banco só aceita se este for o profissional do dono com
 * o escopo de Contatos; caso contrário não faz nada.
 */
export async function enfileirarContatosDaLoja(professionalId: string): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc("brizu_enfileirar_contatos_da_loja", {
    p_professional: professionalId,
  });
  if (error) throw new Error("contacts_backfill_failed");
  return typeof data === "number" ? data : 0;
}
