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

// Schema pós-215 (migration 216) ainda não está nos tipos gerados do
// Supabase. Client sem tipagem para as tabelas novas — o contrato de
// colunas é garantido pela migration + rehearsal.

import {
  decryptSecret,
  encryptSecret,
  generateInviteToken,
  hashInviteToken,
  timingSafeEqualStr,
} from "./secrets.server";

export const GOOGLE_CALENDAR_SCOPES =
  "openid email https://www.googleapis.com/auth/calendar.events";
const STATE_TTL_MS = 10 * 60 * 1000;
export const OAUTH_STATE_COOKIE = "dz23_gcal_oauth";
export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

export type CalendarMode = "DZ23_ONLY" | "GOOGLE_SYNC" | "GOOGLE_PRIMARY_AVAILABILITY";

export function getGoogleEnv(): {
  clientId: string | null;
  clientSecret: string | null;
  redirectUri: string | null;
} {
  return {
    clientId: process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_OAUTH_CLIENT_ID || null,
    clientSecret:
      process.env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_OAUTH_CLIENT_SECRET || null,
    redirectUri: process.env.GOOGLE_REDIRECT_URI || null,
  };
}

/* ----------------------------- OAuth state ----------------------------- */

/** state = kind.refId.timestamp.nonce.hmac — assinado e preso ao navegador iniciador. */
export function signOAuthState(kind: "pro" | "invite", refId: string): string {
  const { clientSecret } = getGoogleEnv();
  if (!clientSecret) throw new Error("google_oauth_not_configured");
  const ts = Date.now().toString();
  const nonce = randomBytes(24).toString("hex");
  const sig = createHmac("sha256", clientSecret)
    .update(`${kind}.${refId}.${ts}.${nonce}`)
    .digest("hex")
    .slice(0, 32);
  return `${kind}.${refId}.${ts}.${nonce}.${sig}`;
}

export function verifyOAuthState(state: string): {
  ok: boolean;
  kind?: "pro" | "invite";
  refId?: string;
  nonce?: string;
} {
  const { clientSecret } = getGoogleEnv();
  if (!clientSecret) return { ok: false };
  const parts = state.split(".");
  if (parts.length !== 5) return { ok: false };
  const [kind, refId, ts, nonce, sig] = parts;
  if (kind !== "pro" && kind !== "invite") return { ok: false };
  if (!/^[a-f0-9]{48}$/.test(nonce)) return { ok: false };
  const expected = createHmac("sha256", clientSecret)
    .update(`${kind}.${refId}.${ts}.${nonce}`)
    .digest("hex")
    .slice(0, 32);
  if (!timingSafeEqualStr(sig, expected)) return { ok: false };
  const age = Date.now() - Number.parseInt(ts, 10);
  if (!Number.isFinite(age) || age < 0 || age > STATE_TTL_MS) return { ok: false };
  return { ok: true, kind, refId, nonce };
}

export function verifyOAuthStateCookie(
  state: string,
  cookieValue?: string,
): {
  ok: boolean;
  kind?: "pro" | "invite";
  refId?: string;
} {
  const verified = verifyOAuthState(state);
  if (!verified.ok || !verified.kind || !verified.refId || !verified.nonce || !cookieValue) {
    return { ok: false };
  }
  if (!timingSafeEqualStr(verified.nonce, cookieValue)) return { ok: false };
  return { ok: true, kind: verified.kind, refId: verified.refId };
}

export function oauthStateCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env["NODE_ENV"] === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: Math.floor(STATE_TTL_MS / 1000),
  };
}

export function buildAuthorizationUrl(state: string, origin: string): string {
  const { clientId } = getGoogleEnv();
  if (!clientId) throw new Error("google_oauth_not_configured");
  const { redirectUri } = getGoogleEnv();
  const redirect = redirectUri || `${origin}/auth/callback/google-calendar`;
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
  gcal_channel_id: string | null;
  gcal_resource_id: string | null;
  gcal_expiration: string | null;
};

export async function getCalendarTokenRow(
  professionalId: string,
): Promise<CalendarTokenRow | null> {
  // Tipos gerados do rehearsal (migration 216+218): query 100% tipada.
  const { data } = await supabaseAdmin
    .from("professional_calendar_tokens")
    .select("*")
    .eq("professional_id", professionalId)
    .eq("provider", "google")
    .maybeSingle();
  return data ?? null;
}

/** Access token válido: usa o atual ou renova via refresh_token criptografado. */
export async function getValidAccessToken(professionalId: string): Promise<string | null> {
  const row = await getCalendarTokenRow(professionalId);
  if (!row) return null;

  const refreshToken = await decryptSecret(row.refresh_token_enc);
  const accessTokenPlain = row.access_token_enc
    ? await decryptSecret(row.access_token_enc)
    : row.access_token;

  const expiresAt = row.expires_at ? new Date(row.expires_at).getTime() : 0;
  if (accessTokenPlain && expiresAt - Date.now() > 60_000) return accessTokenPlain;
  if (!refreshToken) return null;

  const { clientId, clientSecret } = getGoogleEnv();
  if (!clientId || !clientSecret) return null;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }).toString(),
  });
  if (!res.ok) {
    await supabaseAdmin
      .from("professional_calendar_tokens")
      .update({
        state: "TOKEN_EXPIRED",
        error_message: "refresh_failed",
        updated_at: new Date().toISOString(),
      })
      .eq("professional_id", professionalId)
      .eq("provider", "google");
    return null;
  }
  const tok = (await res.json()) as { access_token: string; expires_in?: number };
  const expiresAtIso = new Date(Date.now() + (tok.expires_in ?? 3600) * 1000).toISOString();
  await supabaseAdmin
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
    .eq("provider", "google");
  return tok.access_token;
}

/** Grava tokens do code exchange (já criptografados). */
export async function storeGoogleTokens(params: {
  professionalId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number | null;
  scope: string | null;
  email: string | null;
}): Promise<void> {
  const existing = await getCalendarTokenRow(params.professionalId);
  const refreshEnc = params.refreshToken
    ? await encryptSecret(params.refreshToken)
    : (existing?.refresh_token_enc ?? null);
  const row = {
    provider: "google",
    access_token: null,
    refresh_token: null,
    access_token_enc: await encryptSecret(params.accessToken),
    refresh_token_enc: refreshEnc,
    expires_at: params.expiresIn
      ? new Date(Date.now() + params.expiresIn * 1000).toISOString()
      : null,
    scope: params.scope,
    email: params.email,
    state: "CONNECTED",
    error_message: null,
    updated_at: new Date().toISOString(),
  };
  const { error } = await supabaseAdmin
    .from("professional_calendar_tokens")
    .upsert(
      { professional_id: params.professionalId, ...row },
      { onConflict: "professional_id,provider" },
    );
  if (error) throw new Error(`calendar_token_store_failed:${error.code ?? "unknown"}`);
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

export async function listGoogleCalendars(professionalId: string) {
  const accessToken = await getValidAccessToken(professionalId);
  if (!accessToken) throw new Error("TOKEN_EXPIRED");
  const res = await fetch(
    "https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=writer&maxResults=100",
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!res.ok) throw new Error(res.status === 401 ? "TOKEN_EXPIRED" : "ERROR");
  const body = (await res.json()) as {
    items?: Array<{ id: string; summary: string; primary?: boolean }>;
  };
  return (body.items ?? []).map((c) => ({ id: c.id, name: c.summary, primary: !!c.primary }));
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
    .eq("provider", "google");
  if (error) throw new Error("calendar_sync_state_failed");
}

/** PRIVACIDADE (§5): somente start/end — nunca título/local/participantes. */
export async function fetchGoogleBusy(professionalId: string, from: string, to: string) {
  const row = await getCalendarTokenRow(professionalId);
  if (!row || row.mode === "DZ23_ONLY") return [];
  const accessToken = await getValidAccessToken(professionalId);
  if (!accessToken) throw new Error("TOKEN_EXPIRED");
  const calendarId = row.calendar_id || "primary";
  const res = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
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

export async function disconnectGoogleCalendar(professionalId: string): Promise<void> {
  const row = await getCalendarTokenRow(professionalId);
  if (!row) return;
  // Revoga no Google (best-effort) antes de apagar.
  const accessToken = await decryptSecret(row.access_token_enc);
  const refreshToken = await decryptSecret(row.refresh_token_enc);
  const toRevoke = accessToken ?? refreshToken;
  if (toRevoke) {
    await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: toRevoke }).toString(),
    }).catch(() => undefined);
  }
  await supabaseAdmin.from("calendar_busy_blocks").delete().eq("professional_id", professionalId);
  await supabaseAdmin
    .from("professional_calendar_tokens")
    .delete()
    .eq("professional_id", professionalId)
    .eq("provider", "google");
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
export async function consumeGoogleConnectInvite(token: string): Promise<{
  inviteId: string;
  professionalId: string;
  shopId: string;
} | null> {
  if (!token || token.length > 200) return null;
  const tokenHash = hashInviteToken(token);
  const { data } = await supabaseAdmin
    .from("google_connect_invites")
    .select("id, professional_id, shop_id, status, expires_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (!data) return null;
  const invite = data as {
    id: string;
    professional_id: string;
    shop_id: string;
    status: string;
    expires_at: string;
  };
  if (invite.status !== "PENDING") return null;
  if (new Date(invite.expires_at).getTime() < Date.now()) {
    await supabaseAdmin
      .from("google_connect_invites")
      .update({ status: "EXPIRED" })
      .eq("id", invite.id);
    return null;
  }
  // Single-use: marca USED condicionalmente (evita corrida).
  const { data: updated } = await supabaseAdmin
    .from("google_connect_invites")
    .update({ status: "USED", used_at: new Date().toISOString() })
    .eq("id", invite.id)
    .eq("status", "PENDING")
    .select("id")
    .maybeSingle();
  if (!updated) return null;
  return { inviteId: invite.id, professionalId: invite.professional_id, shopId: invite.shop_id };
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
