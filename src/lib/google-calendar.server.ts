import { logger } from "@/lib/logger";
import { createHash, randomUUID } from "node:crypto";
import { calendarInstant, calendarTimeZone } from "@/lib/google-calendar-time.server";
// Server-only helpers to talk to Google Calendar v3 on behalf of a professional.
// NEVER import this from a route/component or *.functions.ts at module scope.

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { channelTokenFor } from "@/lib/google-calendar-channel-token.server";
import {
  getCalendarTokenRow,
  getValidAccessToken,
  iniciarEnvioGoogle,
  terminarEnvioGoogle,
} from "@/lib/quest/google-calendar-api.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";

const API_BASE = "https://www.googleapis.com/calendar/v3";

async function getValidToken(professionalId: string): Promise<{
  token: string;
  calendarId: string;
  /** chave (refresh token cifrado) da conexão lida: identidade desta escrita */
  conexao: string | null;
} | null> {
  // Estrito: erro de banco ou Google instável LANÇA (a fila tenta de novo);
  // null só quando não há conexão válida mesmo. O token sai preso à conexão lida.
  const row = await getCalendarTokenRow(professionalId, { estrito: true });
  if (!row) return null;
  const token = await getValidAccessToken(professionalId, {
    estrito: true,
    conexao: row.refresh_token_enc ?? undefined,
  });
  if (!token) return null;
  return {
    token,
    calendarId: row.calendar_id || "primary",
    conexao: row.refresh_token_enc ?? null,
  };
}

/**
 * Envia ao Google REGISTRANDO o envio (brizu_iniciar_envio_google): só começa
 * se a conexão ainda está CONNECTED com a mesma chave, e a desconexão espera
 * este envio terminar antes de revogar. Devolve null se não pode enviar.
 */
async function enviarComRegistro(
  professionalId: string,
  conexao: string | null,
  enviar: () => Promise<Response>,
): Promise<Response | null> {
  const envio = await iniciarEnvioGoogle(professionalId, conexao);
  if (!envio) return null;
  try {
    return await enviar();
  } finally {
    await terminarEnvioGoogle(envio).catch(() => undefined);
  }
}

const NAO_REGISTRADO = Symbol("nao_registrado");

/**
 * Igual a enviarComRegistro, mas o registro cobre a OPERAÇÃO INTEIRA (envio,
 * gravação do recibo e, se preciso, a limpeza do que foi parar na conta
 * antiga). A desconexão espera tudo isso terminar antes de revogar.
 */
async function operacaoRegistrada<T>(
  professionalId: string,
  conexao: string | null,
  fazer: () => Promise<T>,
): Promise<T | typeof NAO_REGISTRADO> {
  const envio = await iniciarEnvioGoogle(professionalId, conexao);
  if (!envio) return NAO_REGISTRADO;
  try {
    return await fazer();
  } finally {
    await terminarEnvioGoogle(envio).catch(() => undefined);
  }
}

/** Subconjunto do recurso Event da Google Calendar API v3 que este módulo usa. */
type GCalEvent = {
  id: string;
  summary?: string;
  status?: string;
  transparency?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  startISO?: string;
  endISO?: string;
};

export type GCalEventInput = {
  summary: string;
  description?: string;
  startISO: string;
  endISO: string;
};

export async function upsertEventForAppointment(
  appointmentId: string,
  shopId?: string,
): Promise<{
  ok: boolean;
  eventId?: string;
  reason?: string;
}> {
  let query = supabaseAdmin
    .from("appointments")
    .select(
      "id, shop_id, starts_at, ends_at, status, professional_id, google_event_id, notes, clients(name, phone), services(name)",
    )
    .eq("id", appointmentId);
  if (shopId) query = query.eq("shop_id", shopId);
  const { data: apt, error } = await query.maybeSingle();
  if (error) return { ok: false, reason: "appointment_read_failed" };
  if (!apt) return { ok: false, reason: "appointment_not_found" };

  const tok = await getValidToken((apt as { professional_id: string }).professional_id);
  if (!tok) return { ok: false, reason: "no_token" };

  const clientName = (apt as { clients: { name: string } | null }).clients?.name ?? "Cliente";
  const phone = (apt as { clients: { phone: string | null } | null }).clients?.phone ?? "";
  const serviceName = (apt as { services: { name: string } | null }).services?.name ?? "Serviço";
  const notes = (apt as { notes: string | null }).notes ?? "";

  const body = {
    summary: `${serviceName} — ${clientName}`,
    description: [phone && `Tel: ${phone}`, notes].filter(Boolean).join("\n"),
    start: { dateTime: (apt as { starts_at: string }).starts_at },
    end: { dateTime: (apt as { ends_at: string }).ends_at },
  };

  const existing = (apt as { google_event_id: string | null }).google_event_id;
  const url = existing
    ? `${API_BASE}/calendars/${encodeURIComponent(tok.calendarId)}/events/${encodeURIComponent(existing)}`
    : `${API_BASE}/calendars/${encodeURIComponent(tok.calendarId)}/events`;
  const method = existing ? "PATCH" : "POST";

  const feito = await operacaoRegistrada(
    (apt as { professional_id: string }).professional_id,
    tok.conexao,
    async (): Promise<{ ok: boolean; eventId?: string; reason?: string }> => {
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${tok.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {
        throw new OutboxDeliveryUncertainError("google_upsert_transport_failed");
      });
      if (!res.ok) {
        logger.error("[gcal] event upsert failed", new Error("provider_request_failed"), {
          extra: { status: res.status },
        });
        if (res.status >= 500)
          throw new OutboxDeliveryUncertainError("google_upsert_provider_uncertain");
        return { ok: false, reason: `gcal_${res.status}` };
      }
      const j = (await res.json().catch(() => {
        throw new OutboxDeliveryUncertainError("google_upsert_receipt_invalid");
      })) as { id?: unknown } | null;
      if (!j || typeof j.id !== "string" || !j.id || (existing && j.id !== existing))
        throw new OutboxDeliveryUncertainError("google_upsert_receipt_missing");
      if (!existing) {
        // Grava o ID do evento no agendamento numa transação que confere que a
        // conexão usada ainda é a mesma e está CONNECTED (brizu_gravar_evento_google).
        let resultado: unknown;
        try {
          const { data, error } = await supabaseAdmin.rpc(
            "brizu_gravar_evento_google" as never,
            {
              p_appointment: appointmentId,
              p_shop: apt.shop_id,
              p_professional: (apt as { professional_id: string }).professional_id,
              p_refresh_enc: tok.conexao,
              p_event_id: j.id,
            } as never,
          );
          if (error) throw new Error("rpc");
          resultado = data;
        } catch {
          throw new OutboxDeliveryUncertainError("google_upsert_receipt_persistence_failed");
        }
        if (resultado === "mudou") {
          // A dona desconectou ou trocou de conta durante a criação: o evento
          // nasceu na conta antiga. Apaga de lá (melhor esforço) e lança erro
          // COMUM: a fila tenta de novo, já com a conexão atual.
          const apagou = await fetch(
            `${API_BASE}/calendars/${encodeURIComponent(tok.calendarId)}/events/${encodeURIComponent(j.id)}`,
            {
              method: "DELETE",
              headers: { Authorization: `Bearer ${tok.token}` },
              signal: AbortSignal.timeout(10_000),
            },
          ).catch(() => null);
          if (!apagou || (!apagou.ok && apagou.status !== 404 && apagou.status !== 410)) {
            // Risco conhecido e aceito: não deu para confirmar a limpeza na
            // conta antiga. Fica registrado no log para limpeza manual.
            logger.warn("[gcal] evento da conta antiga nao foi apagado", {
              extra: { appointmentId, status: apagou?.status ?? "rede" },
            });
          }
          throw new Error("google_upsert_conexao_mudou");
        }
        if (resultado === "ja_tem" || resultado === "nao_encontrado") {
          // Outro processo criou o evento deste agendamento ao mesmo tempo e
          // já gravou o ID dele: o nosso é duplicado. Apaga (ainda dentro do
          // registro do envio) e encerra com sucesso — o agendamento já tem
          // seu evento.
          const apagou = await fetch(
            `${API_BASE}/calendars/${encodeURIComponent(tok.calendarId)}/events/${encodeURIComponent(j.id)}`,
            {
              method: "DELETE",
              headers: { Authorization: `Bearer ${tok.token}` },
              signal: AbortSignal.timeout(10_000),
            },
          ).catch(() => null);
          if (!apagou || (!apagou.ok && apagou.status !== 404 && apagou.status !== 410)) {
            // Não confirmou: a fila tenta de novo (o próximo passa a ser PATCH
            // no evento gravado; o duplicado fica registrado no log).
            logger.warn("[gcal] evento duplicado nao foi apagado", {
              extra: { appointmentId, status: apagou?.status ?? "rede" },
            });
            throw new Error("google_upsert_duplicado_nao_apagado");
          }
          return { ok: true, reason: "duplicado_apagado" };
        }
        if (resultado !== "ok")
          throw new OutboxDeliveryUncertainError("google_upsert_receipt_persistence_failed");
      }
      return { ok: true, eventId: j.id };
    },
  );
  if (feito === NAO_REGISTRADO) return { ok: false, reason: "desconectando" };
  return feito;
}

export async function deleteEventForAppointment(
  appointmentId: string,
  shopId?: string,
): Promise<{
  ok: boolean;
  reason?: string;
}> {
  let query = supabaseAdmin
    .from("appointments")
    .select("id, shop_id, professional_id, google_event_id")
    .eq("id", appointmentId);
  if (shopId) query = query.eq("shop_id", shopId);
  const { data: apt, error } = await query.maybeSingle();
  if (error) return { ok: false, reason: "appointment_read_failed" };
  if (!apt) return { ok: false, reason: "appointment_not_found" };
  const eventId = (apt as { google_event_id: string | null }).google_event_id;
  if (!eventId) return { ok: true };

  const tok = await getValidToken((apt as { professional_id: string }).professional_id);
  if (!tok) return { ok: false, reason: "no_token" };

  const url = `${API_BASE}/calendars/${encodeURIComponent(tok.calendarId)}/events/${encodeURIComponent(eventId)}`;
  const res = await enviarComRegistro(
    (apt as { professional_id: string }).professional_id,
    tok.conexao,
    () =>
      fetch(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${tok.token}` },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {
        throw new OutboxDeliveryUncertainError("google_delete_transport_failed");
      }),
  );
  if (!res) return { ok: false, reason: "desconectando" };
  if (!res.ok && res.status !== 404 && res.status !== 410) {
    logger.error("[gcal] event delete failed", new Error("provider_request_failed"), {
      extra: { status: res.status },
    });
    if (res.status >= 500)
      throw new OutboxDeliveryUncertainError("google_delete_provider_uncertain");
    return { ok: false, reason: `gcal_${res.status}` };
  }
  try {
    const receipt = await supabaseAdmin
      .from("appointments")
      .update({ google_event_id: null })
      .eq("id", appointmentId)
      .eq("shop_id", apt.shop_id)
      .eq("google_event_id", eventId)
      .select("id")
      .maybeSingle();
    if (receipt.error || !receipt.data)
      throw new OutboxDeliveryUncertainError("google_delete_receipt_persistence_failed");
  } catch {
    throw new OutboxDeliveryUncertainError("google_delete_receipt_persistence_failed");
  }
  return { ok: true };
}

/**
 * PR-050: Bidirectional Sync - Watch Calendar
 * Registers a webhook to receive notifications for changes in the professional's Google Calendar.
 */
/**
 * Cancela no Google um canal de avisos criado mas não registrado (melhor
 * esforço, com log). Sem resourceId o Google não deixa cancelar: o canal fica
 * sem registro, o receptor recusa os avisos dele (canal desconhecido) e ele
 * expira sozinho em até 7 dias.
 */
async function pararCanal(token: string, channelId: string, resourceId: string | null) {
  if (!resourceId) {
    logger.warn("[gcal] canal sem resourceId nao pode ser cancelado; expira sozinho", {
      extra: { channelId },
    });
    return;
  }
  try {
    const r = await fetch(`${API_BASE}/channels/stop`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id: channelId, resourceId }),
      signal: AbortSignal.timeout(10_000),
    });
    if (r && !r.ok && r.status !== 404) {
      logger.warn("[gcal] canal nao foi cancelado", { extra: { channelId, status: r.status } });
    }
  } catch {
    logger.warn("[gcal] canal nao foi cancelado", { extra: { channelId, status: "rede" } });
  }
}

export async function watchProfessionalCalendar(professionalId: string): Promise<{
  ok: boolean;
  resourceId?: string;
  channelId?: string;
  expiration?: string;
  reason?: string;
}> {
  const tok = await getValidToken(professionalId);
  if (!tok) return { ok: false, reason: "no_token" };

  const channelId = `dz23-${randomUUID()}`;
  const configuredOrigin = process.env.PUBLIC_APP_URL || "https://brizu.com.br";
  const webhookUrl = new URL(
    "/api/public/hooks/google-calendar-webhook",
    configuredOrigin,
  ).toString();

  // O receiver autentica cada notificacao comparando x-goog-channel-token com
  // o token DESTE canal (HMAC do channelId). O Google so devolve esse cabecalho
  // se `token` for enviado AQUI, no registro. Sem isto toda notificacao legitima
  // chega sem token e leva 401 — fail-closed, porem o push sync nunca funciona.
  // E registrar sem segredo configurado seria criar um canal que o receiver
  // rejeitaria para sempre.
  const channelToken = channelTokenFor(channelId);
  if (!channelToken) {
    logger.warn(
      "[gcal] segredo do webhook nao configurado; canal nao sera registrado (nunca poderia ser autenticado)",
    );
    return { ok: false, reason: "webhook_secret_missing" };
  }

  const feito = await operacaoRegistrada(professionalId, tok.conexao, async () => {
    const res = await fetch(
      `${API_BASE}/calendars/${encodeURIComponent(tok.calendarId)}/events/watch`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tok.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          id: channelId,
          type: "web_hook",
          address: webhookUrl,
          params: { ttl: "604800" },
          // Mecanismo oficial de autenticação do push do Google: o valor volta em
          // `X-Goog-Channel-Token` e o webhook o confere em tempo constante.
          token: channelToken,
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );

    if (!res.ok) {
      logger.error("[gcal] watch failed", new Error("provider_request_failed"), {
        extra: { status: res.status },
      });
      return { ok: false, reason: `gcal_watch_${res.status}` };
    }

    const j = (await res.json().catch(() => null)) as {
      id?: unknown;
      resourceId?: unknown;
      expiration?: unknown;
    } | null;
    const expiration =
      typeof j?.expiration === "string" || typeof j?.expiration === "number"
        ? Number(j.expiration)
        : NaN;
    if (
      !j ||
      j.id !== channelId ||
      typeof j.resourceId !== "string" ||
      !j.resourceId ||
      !Number.isSafeInteger(expiration) ||
      expiration <= Date.now() ||
      expiration > 8.64e15
    ) {
      // 2xx sem recibo válido: o Google pode ter criado o canal. Cancela.
      await pararCanal(
        tok.token,
        channelId,
        typeof j?.resourceId === "string" ? j.resourceId : null,
      );
      return { ok: false, reason: "watch_receipt_invalid" };
    }
    const expiresAt = new Date(expiration).toISOString();

    // Grava o canal SÓ na mesma conexão (mesma chave, ainda CONNECTED). Se ela
    // mudou durante o POST, o canal é da conta antiga: cancela no Google e não
    // grava na conexão nova.
    let gravar = supabaseAdmin
      .from("professional_calendar_tokens")
      .update({
        gcal_resource_id: j.resourceId,
        gcal_channel_id: channelId,
        gcal_expiration: expiresAt,
      })
      .eq("professional_id", professionalId)
      .eq("provider", "google")
      .eq("state", "CONNECTED");
    gravar = tok.conexao
      ? gravar.eq("refresh_token_enc", tok.conexao)
      : gravar.is("refresh_token_enc", null);
    const receipt = await gravar.select("professional_id").maybeSingle();
    // Qualquer resultado que não confirme a gravação (conexão mudou OU erro do
    // banco): o canal recém-criado não fica registrado — cancela no Google.
    if (receipt.error || receipt.data?.professional_id !== professionalId) {
      await pararCanal(tok.token, channelId, j.resourceId);
      return {
        ok: false,
        reason: receipt.error ? "watch_receipt_persistence_failed" : "watch_conexao_mudou",
      };
    }

    return {
      ok: true,
      resourceId: j.resourceId,
      channelId,
      expiration: expiresAt,
    };
  });
  if (feito === NAO_REGISTRADO) return { ok: false, reason: "desconectando" };
  return feito;
}

/**
 * Reconcile events from Google Calendar that were created/modified externally.
 */
export async function reconcileCalendarEvents(
  professionalId: string,
): Promise<{ ok: boolean; count: number }> {
  // A failed or partial read must never become an authoritative empty snapshot.
  try {
    return await reconcileCompleteCalendar(professionalId);
  } catch {
    logger.warn("[gcal] reconciliation incomplete", {
      extra: { professionalId, reason: "calendar_snapshot_or_persistence_failed" },
    });
    return { ok: false, count: 0 };
  }
}

async function reconcileCompleteCalendar(professionalId: string) {
  const tok = await getValidToken(professionalId);
  if (!tok) return { ok: false, count: 0 };
  // A importação inteira (ler a agenda E gravar os bloqueios) é um envio
  // registrado: não começa depois do clique em Desconectar, e a desconexão
  // espera ela terminar antes de limpar os bloqueios do Google.
  const feito = await operacaoRegistrada(professionalId, tok.conexao, () =>
    reconcileComToken(professionalId, tok),
  );
  if (feito === NAO_REGISTRADO) return { ok: false, count: 0 };
  return feito;
}

async function reconcileComToken(
  professionalId: string,
  tok: { token: string; calendarId: string; conexao: string | null },
) {
  const now = Date.now();
  const timeMin = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
  const timeMax = new Date(now + 60 * 24 * 60 * 60 * 1000).toISOString();
  const parameters = new URLSearchParams({
    timeMin,
    timeMax,
    singleEvents: "true",
    showDeleted: "false",
    maxResults: "2500",
    fields:
      "kind,etag,timeZone,nextSyncToken,nextPageToken,items(id,start,end,status,transparency)",
  });
  const events = new Map<string, GCalEvent>();
  const seenPages = new Set<string>();
  let pageToken: string | undefined;
  let collectionZone: string | undefined;
  for (let page = 0; ; page += 1) {
    if (page >= 20) throw new Error("calendar_page_limit");
    if (pageToken) parameters.set("pageToken", pageToken);
    const response = await fetch(
      `${API_BASE}/calendars/${encodeURIComponent(tok.calendarId)}/events?${parameters}`,
      { headers: { Authorization: `Bearer ${tok.token}` }, signal: AbortSignal.timeout(10_000) },
    );
    if (!response.ok) throw new Error("calendar_read_failed");
    const body = (await response.json()) as {
      kind?: unknown;
      etag?: unknown;
      timeZone?: unknown;
      items?: unknown;
      nextPageToken?: unknown;
      nextSyncToken?: unknown;
    } | null;
    if (
      !body ||
      body.kind !== "calendar#events" ||
      typeof body.etag !== "string" ||
      !body.etag ||
      (body.items !== undefined && !Array.isArray(body.items))
    )
      throw new Error("calendar_snapshot_invalid");
    const zone = calendarTimeZone(body.timeZone);
    if (collectionZone && collectionZone !== zone) throw new Error("calendar_timezone_changed");
    collectionZone = zone;
    // Google may omit an empty items collection. It is authoritative only with
    // the collection envelope and the documented continuation/completion token.
    if (
      body.nextPageToken === undefined &&
      (typeof body.nextSyncToken !== "string" || !body.nextSyncToken)
    )
      throw new Error("calendar_snapshot_incomplete");
    for (const item of (body.items ?? []) as unknown[]) {
      const event = item as GCalEvent | null;
      if (
        !event ||
        typeof event.id !== "string" ||
        !event.id ||
        event.id.length > 2048 ||
        events.has(event.id) ||
        events.size >= 10000
      )
        throw new Error("calendar_event_invalid");
      if (event.status !== "cancelled" && event.transparency !== "transparent") {
        if ((event.start?.date !== undefined) !== (event.end?.date !== undefined))
          throw new Error("calendar_interval_mixed");
        event.startISO = calendarInstant(event.start, zone);
        event.endISO = calendarInstant(event.end, zone);
        if (event.endISO <= event.startISO) throw new Error("calendar_interval_invalid");
      }
      events.set(event.id, event);
    }
    if (body.nextPageToken === undefined) break;
    if (
      typeof body.nextPageToken !== "string" ||
      !body.nextPageToken ||
      body.nextPageToken.length > 2048 ||
      seenPages.has(body.nextPageToken)
    )
      throw new Error("calendar_page_token_invalid");
    pageToken = body.nextPageToken;
    seenPages.add(pageToken);
  }

  const professional = await supabaseAdmin
    .from("professionals")
    .select("shop_id")
    .eq("id", professionalId)
    .single();
  if (professional.error || !professional.data?.shop_id)
    throw new Error("professional_read_failed");
  const shopId = professional.data.shop_id;
  const prefix = "gcal:";
  const currentBlocks: Array<{ id: string; reason: string | null }> = [];
  // PostgREST also paginates. Order + explicit ranges prevent a truncated map.
  for (let page = 0; ; page += 1) {
    if (page >= 20) throw new Error("calendar_block_limit");
    const result = await supabaseAdmin
      .from("barber_schedule_blocks")
      .select("id, reason")
      .eq("shop_id", shopId)
      .eq("professional_id", professionalId)
      .like("reason", `${prefix}%`)
      .gt("ends_at", timeMin)
      .lt("starts_at", timeMax)
      .order("id")
      .range(page * 500, page * 500 + 499);
    if (result.error || !Array.isArray(result.data)) throw new Error("calendar_blocks_read_failed");
    currentBlocks.push(...result.data);
    if (result.data.length < 500) break;
  }
  const existing = new Map<string, string>();
  for (const block of currentBlocks) {
    if (!block.reason?.startsWith(prefix) || existing.has(block.reason.slice(prefix.length)))
      throw new Error("calendar_blocks_ambiguous");
    existing.set(block.reason.slice(prefix.length), block.id);
  }
  const ownEvents = new Set<string>();
  const eventIds = [...events.keys()];
  for (let offset = 0; offset < eventIds.length; offset += 100) {
    const result = await supabaseAdmin
      .from("appointments")
      .select("google_event_id")
      .eq("shop_id", shopId)
      .eq("professional_id", professionalId)
      .neq("status", "canceled")
      .in("google_event_id", eventIds.slice(offset, offset + 100))
      .limit(101);
    if (result.error || !Array.isArray(result.data) || result.data.length > 100)
      throw new Error("calendar_appointments_read_failed");
    for (const row of result.data) if (row.google_event_id) ownEvents.add(row.google_event_id);
  }

  // All provider and database reads completed before the first write.
  const found = new Set<string>();
  for (const event of events.values()) {
    if (
      event.status === "cancelled" ||
      event.transparency === "transparent" ||
      ownEvents.has(event.id)
    )
      continue;
    const start = event.startISO!;
    const end = event.endISO!;
    if (end <= timeMin || start >= timeMax) continue;
    found.add(event.id);
    const block = {
      shop_id: shopId,
      professional_id: professionalId,
      starts_at: start,
      ends_at: end,
      title: "Indisponível — Agenda pessoal",
      reason: prefix + event.id,
    };
    const existingId = existing.get(event.id);
    // Stable scoped UUID gives concurrent first imports the same primary key.
    const hash = createHash("sha256")
      .update(JSON.stringify(["gcal-block-v1", shopId, professionalId, tok.calendarId, event.id]))
      .digest("hex");
    const id =
      existingId ??
      `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    const receipt = existingId
      ? await supabaseAdmin
          .from("barber_schedule_blocks")
          .update(block)
          .eq("id", id)
          .eq("shop_id", shopId)
          .eq("professional_id", professionalId)
          .eq("reason", prefix + event.id)
          .select("id")
          .maybeSingle()
      : await supabaseAdmin
          .from("barber_schedule_blocks")
          .upsert({ id, ...block }, { onConflict: "id" })
          .select("id")
          .maybeSingle();
    if (receipt.error || receipt.data?.id !== id) throw new Error("calendar_block_write_failed");
  }
  const staleIds = [...existing.entries()]
    .filter(([eventId]) => !found.has(eventId))
    .map(([, id]) => id);
  for (let offset = 0; offset < staleIds.length; offset += 100) {
    const ids = staleIds.slice(offset, offset + 100);
    const receipt = await supabaseAdmin
      .from("barber_schedule_blocks")
      .delete()
      .in("id", ids)
      .eq("shop_id", shopId)
      .eq("professional_id", professionalId)
      .like("reason", `${prefix}%`)
      .gt("ends_at", timeMin)
      .lt("starts_at", timeMax)
      .select("id");
    if (
      receipt.error ||
      !Array.isArray(receipt.data) ||
      receipt.data.length !== ids.length ||
      receipt.data.some((row) => !ids.includes(row.id))
    )
      throw new Error("calendar_block_delete_failed");
  }
  return { ok: true, count: events.size };
}
