import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { createHash, randomUUID } from "node:crypto";
import { calendarInstant, calendarTimeZone } from "@/lib/google/google-calendar-time.server";
// Server-only helpers to talk to Google Calendar v3 on behalf of a professional.
// NEVER import this from a route/component or *.functions.ts at module scope.

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { channelTokenFor } from "@/lib/google/google-calendar-channel-token.server";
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
  /** canal de avisos registrado na leitura (para trocar com segurança) */
  canal: { id: string; recurso: string | null } | null;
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
    canal: row.gcal_channel_id
      ? { id: row.gcal_channel_id, recurso: row.gcal_resource_id ?? null }
      : null,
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
  extendedProperties?: { private?: Record<string, unknown> };
};

/**
 * Marca gravada no evento criado pelo Brizu (propriedade privada, visível só na
 * agenda do profissional): o id do atendimento. É por ela que a releitura
 * reconhece um evento nosso que o banco ainda não ligou, ou não liga mais, ao
 * atendimento deste profissional.
 */
const MARCA_DO_ATENDIMENTO = "brizu_agendamento";
/**
 * De qual ficha é o evento, enquanto ele mostra dado de cliente. É por ela que a saída da equipe acha, na agenda de quem
 * saiu, os eventos a limpar (google-encerrar.server.ts), inclusive os que o banco não ligou a atendimento nenhum.
 */
export const MARCA_DO_PROFISSIONAL = "brizu_profissional";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

type ResultadoDoEvento = { ok: boolean; eventId?: string; reason?: string };

/** Quantas vezes seguir uma situação que muda no meio antes de devolver à fila. */
const PASSADAS_DA_SITUACAO = 3;
const EVENTO_SUMIU = "evento_sumiu_do_google";

/**
 * Deixa o Google igual ao atendimento: cancelado sai da agenda; os demais são
 * criados ou atualizados (reativar cria de novo). Falta e conclusão mantêm o
 * evento, que é o registro do horário usado, e não criam um que não existia.
 *
 * A situação é relida depois de cada escrita: um cancelamento gravado enquanto
 * o evento nascia não acharia o que apagar, e uma reativação durante a exclusão
 * ficaria sem evento.
 *
 * A loja é obrigatória: o agendamento só é lido dentro dela (o id sozinho é
 * global e serviria para alcançar outra loja se um chamador esquecesse a checagem).
 */
export async function upsertEventForAppointment(
  appointmentId: string,
  shopId: string,
): Promise<ResultadoDoEvento> {
  for (let passada = 0; passada < PASSADAS_DA_SITUACAO; passada++) {
    const { cancelado, ...resultado } = await espelharAtendimento(appointmentId, shopId);
    if (!resultado.ok) return resultado;
    const agora = await supabaseAdmin
      .from("appointments")
      .select("status")
      .eq("id", appointmentId)
      .eq("shop_id", shopId)
      .maybeSingle();
    // erro comum: a fila repete, e repetir é seguro (PATCH ou exclusão do mesmo evento)
    if (agora.error || !agora.data) throw new Error("google_upsert_situacao_nao_conferida");
    if ((agora.data.status === "canceled") === cancelado) return resultado;
  }
  throw new Error("google_upsert_situacao_mudou");
}

async function espelharAtendimento(
  appointmentId: string,
  shopId: string,
  /** false na segunda tentativa, depois de soltar um evento que sumiu do Google */
  podeRecriar = true,
): Promise<ResultadoDoEvento & { cancelado?: boolean }> {
  // sem loja, nada: chamador fora do tsc (script, rota nova) não vira "não achou" mudo
  if (!shopId?.trim()) return { ok: false, reason: "missing_shop" };
  const { data: apt, error } = await supabaseAdmin
    .from("appointments")
    .select(
      "id, shop_id, starts_at, ends_at, status, professional_id, google_event_id, notes, clients(name, phone), services(name)",
    )
    .eq("id", appointmentId)
    .eq("shop_id", shopId)
    .maybeSingle();
  if (error) return { ok: false, reason: "appointment_read_failed" };
  if (!apt) return { ok: false, reason: "appointment_not_found" };

  const situacao = (apt as { status: string }).status;
  if (situacao === "canceled")
    return { ...(await deleteEventForAppointment(appointmentId, shopId)), cancelado: true };
  const existing = (apt as { google_event_id: string | null }).google_event_id;
  if (!existing && (situacao === "completed" || situacao === "no_show"))
    return { ok: true, reason: "encerrado_sem_evento", cancelado: false };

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
    // evento apagado no Google que ainda aceita alteração volta a valer
    status: "confirmed",
    extendedProperties: {
      private: {
        [MARCA_DO_ATENDIMENTO]: appointmentId,
        [MARCA_DO_PROFISSIONAL]: (apt as { professional_id: string }).professional_id,
      },
    },
  };

  const url = existing
    ? `${API_BASE}/calendars/${encodeURIComponent(tok.calendarId)}/events/${encodeURIComponent(existing)}`
    : `${API_BASE}/calendars/${encodeURIComponent(tok.calendarId)}/events`;
  const method = existing ? "PATCH" : "POST";

  const feito = await operacaoRegistrada(
    (apt as { professional_id: string }).professional_id,
    tok.conexao,
    async (): Promise<ResultadoDoEvento> => {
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
      if (existing && (res.status === 404 || res.status === 410))
        return { ok: false, reason: EVENTO_SUMIU };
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
  if (feito.reason === EVENTO_SUMIU && existing && podeRecriar) {
    // não existe mais nesta agenda: solta o id (só se ainda for ele) e cria outro
    const solto = await supabaseAdmin
      .from("appointments")
      .update({ google_event_id: null })
      .eq("id", appointmentId)
      .eq("shop_id", shopId)
      .eq("google_event_id", existing)
      .select("id")
      .maybeSingle();
    if (solto.error) throw new Error("google_upsert_evento_sumido_nao_solto");
    return espelharAtendimento(appointmentId, shopId, false);
  }
  return { ...feito, cancelado: false };
}

export async function deleteEventForAppointment(
  appointmentId: string,
  shopId: string,
): Promise<{
  ok: boolean;
  reason?: string;
}> {
  if (!shopId?.trim()) return { ok: false, reason: "missing_shop" };
  const { data: apt, error } = await supabaseAdmin
    .from("appointments")
    .select("id, shop_id, professional_id, google_event_id")
    .eq("id", appointmentId)
    .eq("shop_id", shopId)
    .maybeSingle();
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
    if (receipt.error)
      throw new OutboxDeliveryUncertainError("google_delete_receipt_persistence_failed");
    if (!receipt.data) {
      // outra execução (a Sofia e a fila, por exemplo) já soltou o id, e pode ter recriado o evento
      const atual = await supabaseAdmin
        .from("appointments")
        .select("google_event_id")
        .eq("id", appointmentId)
        .eq("shop_id", apt.shop_id)
        .maybeSingle();
      if (atual.error || !atual.data || atual.data.google_event_id === eventId)
        throw new OutboxDeliveryUncertainError("google_delete_receipt_persistence_failed");
    }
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
export async function pararCanal(token: string, channelId: string, resourceId: string | null) {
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
  const configuredOrigin = lerAmbiente("PUBLIC_APP_URL") || "https://brizu.com.br";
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

    // Grava o canal SÓ na mesma conexão (mesma chave, ainda CONNECTED) e só se
    // o canal registrado ainda é o lido (compare-and-swap: duas trocas ao mesmo
    // tempo não deixam um canal sem registro — quem perde cancela o SEU canal
    // novo abaixo). No MESMO comando a releitura que cobre a troca fica
    // pendente (hora do banco): uma queda logo depois não perde avisos.
    const receipt = (await supabaseAdmin.rpc(
      "brizu_gravar_canal_google" as never,
      {
        _professional_id: professionalId,
        _conexao: tok.conexao,
        _canal_anterior: tok.canal?.id ?? null,
        _canal: channelId,
        _recurso: j.resourceId,
        _expira: expiresAt,
      } as never,
    )) as unknown as { data: unknown; error: unknown };
    // Qualquer resultado que não confirme a gravação (conexão mudou OU erro do
    // banco): o canal recém-criado não fica registrado — cancela no Google.
    if (receipt.error) {
      // Ambíguo: a gravação pode ter sido aplicada e só a resposta se perdeu.
      // Relê o registro: se ele CONFIRMADAMENTE não aponta para o canal novo,
      // cancela o novo (não deixa um canal sobrando por tentativa). Se a
      // releitura também falhar, não cancela — o receptor recusa um canal sem
      // registro e ele expira sozinho.
      const conferencia = await supabaseAdmin
        .from("professional_calendar_tokens")
        .select("gcal_channel_id")
        .eq("professional_id", professionalId)
        .eq("provider", "google")
        .maybeSingle();
      if (!conferencia.error && conferencia.data?.gcal_channel_id === channelId) {
        // a gravação valeu: segue como sucesso (cancela o antigo abaixo)
      } else {
        if (!conferencia.error) await pararCanal(tok.token, channelId, j.resourceId);
        return { ok: false, reason: "watch_receipt_persistence_failed" };
      }
    } else if (receipt.data !== professionalId) {
      // Confirmado que nada foi gravado (conexão ou canal mudou): cancela o novo.
      await pararCanal(tok.token, channelId, j.resourceId);
      return { ok: false, reason: "watch_conexao_mudou" };
    }

    // O antigo deixa de valer no receptor (o registro aponta para o novo);
    // cancelar no Google evita avisos inúteis até ele expirar.
    if (tok.canal && tok.canal.id !== channelId) {
      await pararCanal(tok.token, tok.canal.id, tok.canal.recurso);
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
/** Prazo de uma releitura quando quem chama não dá um (aviso, sincronização). */
const RELEITURA_PADRAO_MS = 60_000;
/** Mínimo de tempo para valer a pena reler de novo um pedido que chegou no meio. */
const RELEITURA_REPETIR_MS = 20_000;

/**
 * Relê a agenda do Google e atualiza os bloqueios.
 *
 * Uma releitura por vez por profissional (brizu_iniciar_releitura_google):
 * duas ao mesmo tempo poderiam gravar fora de ordem. Quem encontra a trava
 * ocupada registra o pedido e sai (`adiada`); quem segura a trava relê de
 * novo ao terminar se houve pedido no meio, ou — sem tempo — deixa a releitura
 * pendente para a rotina (`pendente`).
 */
export async function reconcileCalendarEvents(
  professionalId: string,
  opcoes: { prazo?: number } = {},
): Promise<{ ok: boolean; count: number; adiada?: true; pendente?: true }> {
  // adiada: NÃO é sucesso (ok false) — nada foi lido; o pedido ficou gravado.
  const prazo = opcoes.prazo ?? Date.now() + RELEITURA_PADRAO_MS;
  let ultimo: { ok: boolean; count: number } = { ok: false, count: 0 };
  for (let rodada = 0; rodada < 3; rodada++) {
    const segundos = Math.ceil((prazo - Date.now()) / 1000) + 60;
    const trava = (await supabaseAdmin.rpc("brizu_iniciar_releitura_google", {
      _professional_id: professionalId,
      _segundos: segundos,
    })) as unknown as { data: unknown; error: unknown };
    if (trava.error || typeof trava.data !== "string") {
      logger.warn("[gcal] trava da releitura indisponivel", { extra: { professionalId } });
      return { ok: false, count: 0 };
    }
    const id = trava.data;
    if (id === "sem_conexao") return { ok: false, count: 0 };
    // Ocupada: na 1ª tentativa nada foi lido (adiada). Numa repetição, outra
    // releitura pegou a trava antes — o pedido ainda não foi atendido por
    // esta: o resultado NÃO é final (pendente; a pendência está gravada).
    if (id === "ocupada")
      return rodada === 0 ? { ok: false, count: 0, adiada: true } : { ...ultimo, pendente: true };

    // Gravação longa: renova a trava a cada 10 gravações; perdeu (venceu e outra
    // releitura pegou) → para de gravar na hora.
    const manterTrava = async () => {
      const m = (await supabaseAdmin.rpc("brizu_manter_releitura_google", {
        _professional_id: professionalId,
        _id: id,
        _segundos: 120,
      })) as unknown as { data: unknown; error: unknown };
      if (m.error || m.data !== true) throw new Error("calendar_trava_perdida");
    };
    // A failed or partial read must never become an authoritative empty snapshot.
    try {
      ultimo = await reconcileCompleteCalendar(professionalId, id, prazo, manterTrava);
    } catch {
      logger.warn("[gcal] reconciliation incomplete", {
        extra: { professionalId, reason: "calendar_snapshot_or_persistence_failed" },
      });
      ultimo = { ok: false, count: 0 };
    }
    // Releitura OK sem pedido no meio consome a pendência (no banco); com
    // pedido, a pendência fica gravada e esta função relê de novo se der tempo.
    const fim = (await supabaseAdmin.rpc("brizu_terminar_releitura_google", {
      _professional_id: professionalId,
      _id: id,
      _ok: ultimo.ok,
    })) as unknown as { data: unknown; error: unknown };
    if (fim.error) return { ok: false, count: ultimo.count };
    if (fim.data === null) {
      // a trava não era mais desta releitura: o resultado não vale
      logger.warn("[gcal] releitura perdeu a trava", { extra: { professionalId } });
      return { ok: false, count: ultimo.count };
    }
    if (fim.data !== true || !ultimo.ok) return ultimo;
    // ainda resta releitura (pedido no meio, ou pendência mais nova que esta
    // releitura, como a de uma troca de canal): relê de novo se der tempo
    if (prazo - Date.now() < RELEITURA_REPETIR_MS) return { ...ultimo, pendente: true };
  }
  return { ...ultimo, pendente: true };
}

async function reconcileCompleteCalendar(
  professionalId: string,
  /** id da trava da releitura: toda gravação de bloqueio confere com ele */
  trava: string,
  prazo?: number,
  manterTrava?: () => Promise<void>,
) {
  const tok = await getValidToken(professionalId);
  if (!tok) return { ok: false, count: 0 };
  // A importação inteira (ler a agenda E gravar os bloqueios) é um envio
  // registrado: não começa depois do clique em Desconectar, e a desconexão
  // espera ela terminar antes de limpar os bloqueios do Google.
  const feito = await operacaoRegistrada(professionalId, tok.conexao, () =>
    reconcileComToken(professionalId, tok, trava, prazo, manterTrava),
  );
  if (feito === NAO_REGISTRADO) return { ok: false, count: 0 };
  return feito;
}

async function reconcileComToken(
  professionalId: string,
  tok: { token: string; calendarId: string; conexao: string | null },
  /** id da trava da releitura ("fencing"): o banco recusa gravar sem ela */
  trava: string,
  /** instante (ms) em que a operação inteira tem de ter terminado */
  prazo?: number,
  /** renova a trava da releitura; lança se ela foi perdida */
  manterTrava?: () => Promise<void>,
) {
  // As leituras (Google e banco) têm de acabar antes da janela de gravação:
  // as gravações só começam com pelo menos esses 15 s pela frente, e nunca
  // param no meio (uma agenda gravada pela metade é pior que nenhuma).
  const JANELA_GRAVACAO_MS = 15_000;
  const limiteLeitura = prazo === undefined ? undefined : prazo - JANELA_GRAVACAO_MS;
  const restante = () =>
    limiteLeitura === undefined ? 10_000 : Math.min(10_000, limiteLeitura - Date.now());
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
      "kind,etag,timeZone,nextSyncToken,nextPageToken,items(id,start,end,status,transparency,extendedProperties/private)",
  });
  const events = new Map<string, GCalEvent>();
  const seenPages = new Set<string>();
  let pageToken: string | undefined;
  let collectionZone: string | undefined;
  for (let page = 0; ; page += 1) {
    if (page >= 20) throw new Error("calendar_page_limit");
    if (restante() <= 0) throw new Error("calendar_prazo");
    if (pageToken) parameters.set("pageToken", pageToken);
    const response = await fetch(
      `${API_BASE}/calendars/${encodeURIComponent(tok.calendarId)}/events?${parameters}`,
      {
        headers: { Authorization: `Bearer ${tok.token}` },
        signal: AbortSignal.timeout(restante()),
      },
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

  // Leitura completa, mas sem tempo para gravar: desiste sem gravar nada.
  if (restante() <= 0) throw new Error("calendar_prazo");
  const sinal = () => AbortSignal.timeout(Math.max(restante(), 1));
  const professional = await supabaseAdmin
    .from("professionals")
    .select("shop_id")
    .eq("id", professionalId)
    .abortSignal(sinal())
    .single();
  if (professional.error || !professional.data?.shop_id)
    throw new Error("professional_read_failed");
  const shopId = professional.data.shop_id;
  const prefix = "gcal:";
  const currentBlocks: Array<{ id: string; reason: string | null }> = [];
  // PostgREST also paginates. Order + explicit ranges prevent a truncated map.
  for (let page = 0; ; page += 1) {
    if (page >= 20) throw new Error("calendar_block_limit");
    if (restante() <= 0) throw new Error("calendar_prazo");
    const result = await supabaseAdmin
      .from("barber_schedule_blocks")
      .select("id, reason")
      .eq("shop_id", shopId)
      .eq("professional_id", professionalId)
      .like("reason", `${prefix}%`)
      .gt("ends_at", timeMin)
      .lt("starts_at", timeMax)
      .order("id")
      .range(page * 500, page * 500 + 499)
      .abortSignal(sinal());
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
  // Evento nosso nunca vira bloqueio "Agenda pessoal". Com atendimento em aberto
  // ou encerrado neste profissional, o id basta. Nos outros casos (cancelado que
  // ainda não saiu do Google, atendimento passado a outro profissional, id ainda
  // não gravado) só vale com o MESMO horário do atendimento: se alguém mudou o
  // horário no Google, ou copiou o evento, pode ser compromisso de verdade, e o
  // bloqueio fica. Bloqueio criado antes por engano sai logo abaixo, como todo
  // bloqueio sem evento pessoal correspondente.
  const ownEvents = new Set<string>();
  const mesmoHorario = (evento: GCalEvent, apt: { starts_at: string; ends_at: string }) =>
    evento.startISO !== undefined &&
    evento.endISO !== undefined &&
    Date.parse(evento.startISO) === Date.parse(apt.starts_at) &&
    Date.parse(evento.endISO) === Date.parse(apt.ends_at);
  const eventIds = [...events.keys()];
  for (let offset = 0; offset < eventIds.length; offset += 100) {
    // um id de evento pode estar em mais de um atendimento (sem índice único): lê com folga
    const result = await supabaseAdmin
      .from("appointments")
      .select("google_event_id, status, starts_at, ends_at")
      .eq("shop_id", shopId)
      .eq("professional_id", professionalId)
      .in("google_event_id", eventIds.slice(offset, offset + 100))
      .limit(201)
      .abortSignal(sinal());
    if (result.error || !Array.isArray(result.data) || result.data.length > 200)
      throw new Error("calendar_appointments_read_failed");
    for (const row of result.data) {
      const evento = row.google_event_id ? events.get(row.google_event_id) : undefined;
      if (evento && (row.status !== "canceled" || mesmoHorario(evento, row)))
        ownEvents.add(evento.id);
    }
  }
  const marcados = new Map<string, GCalEvent[]>();
  for (const evento of events.values()) {
    const marca = evento.extendedProperties?.private?.[MARCA_DO_ATENDIMENTO];
    if (ownEvents.has(evento.id) || typeof marca !== "string" || !UUID.test(marca)) continue;
    marcados.set(marca, [...(marcados.get(marca) ?? []), evento]);
  }
  const marcas = [...marcados.keys()];
  for (let offset = 0; offset < marcas.length; offset += 100) {
    const result = await supabaseAdmin
      .from("appointments")
      .select("id, starts_at, ends_at")
      .eq("shop_id", shopId)
      .in("id", marcas.slice(offset, offset + 100))
      .abortSignal(sinal());
    if (result.error || !Array.isArray(result.data))
      throw new Error("calendar_appointments_read_failed");
    for (const row of result.data)
      for (const evento of marcados.get(row.id) ?? [])
        if (mesmoHorario(evento, row)) ownEvents.add(evento.id);
  }

  // All provider and database reads completed before the first write.
  if (restante() <= 0) throw new Error("calendar_prazo");
  let gravadas = 0;
  let conferidaEm = 0;
  // a cada 10 gravações ou 20 s (cada comando no banco tem teto de 8 s)
  const conferirTrava = async () => {
    if (!manterTrava) return;
    if (gravadas++ % 10 === 0 || Date.now() - conferidaEm > 20_000) {
      await manterTrava();
      conferidaEm = Date.now();
    }
  };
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
    await conferirTrava();
    // A função confere a trava NO MESMO comando da gravação (e segura a linha
    // da conexão): uma releitura que perdeu a trava não grava nada.
    const receipt = (await supabaseAdmin.rpc("brizu_aplicar_bloqueio_google", {
      _professional_id: professionalId,
      _trava: trava,
      _id: id,
      _shop_id: block.shop_id,
      _starts_at: block.starts_at,
      _ends_at: block.ends_at,
      _title: block.title,
      _reason: block.reason,
      _existente: Boolean(existingId),
    })) as unknown as { data: unknown; error: unknown };
    if (receipt.error || receipt.data !== id) throw new Error("calendar_block_write_failed");
  }
  const staleIds = [...existing.entries()]
    .filter(([eventId]) => !found.has(eventId))
    .map(([, id]) => id);
  for (let offset = 0; offset < staleIds.length; offset += 100) {
    const ids = staleIds.slice(offset, offset + 100);
    if (manterTrava) await manterTrava();
    // Remoção também confere a trava no mesmo comando.
    const receipt = (await supabaseAdmin.rpc("brizu_remover_bloqueios_google", {
      _professional_id: professionalId,
      _trava: trava,
      _shop_id: shopId,
      _ids: ids,
      _time_min: timeMin,
      _time_max: timeMax,
    })) as unknown as { data: unknown; error: unknown };
    const removidos = Array.isArray(receipt.data) ? (receipt.data as unknown[]) : null;
    if (
      receipt.error ||
      !removidos ||
      removidos.length !== ids.length ||
      removidos.some((x) => typeof x !== "string" || !ids.includes(x))
    )
      throw new Error("calendar_block_delete_failed");
  }
  return { ok: true, count: events.size };
}

/** Renova o canal que vence nas próximas 48 h (o Google dá no máximo 7 dias). */
const RENOVAR_CANAL_ANTES_MS = 48 * 3600 * 1000;
/** Orçamento de tempo de uma execução (o pg_net espera até 300 s). */
const RENOVAR_ORCAMENTO_MS = 75_000;
const RENOVAR_LOTE = 10;
/** Releitura só começa com esta folga; senão fica pendente para a próxima. */
const RENOVAR_FOLGA_RELEITURA_MS = 45_000;
/** Tempo máximo de uma releitura (leitura + janela de gravação). */
const RENOVAR_FATIA_RELEITURA_MS = 40_000;
const RENOVAR_MAXIMO = 200;

type Reservada = {
  professional_id: string;
  /** identificador desta reserva: só ele solta (ver a migração) */
  reserva: string;
  precisa_canal: boolean;
};

/** Esperas na fila depois de soltar a reserva. */
const ESPERA = {
  /** não processada nesta execução: volta já */
  devolver: 0,
  /** deu certo: um intervalo curto garante que não volta na mesma execução */
  ok: 600,
  /** falhou: 6 h, para quem tem problema permanente não ocupar a fila */
  falha: 6 * 3600,
  /** só a releitura falhou (canal em dia): 2 h — a renovação de canais vem
   * antes na fila, então isto não atrasa ninguém */
  falhaReleitura: 2 * 3600,
} as const;

/** Solta a reserva com a espera dada. relerPendente null mantém o valor. */
async function liberarRenovacao(
  l: Reservada,
  espera: keyof typeof ESPERA,
  relerPendente: boolean | null,
): Promise<void> {
  const { error } = await supabaseAdmin.rpc(
    "brizu_liberar_renovacao_google" as never,
    {
      _professional_id: l.professional_id,
      _reserva: l.reserva,
      _espera_s: ESPERA[espera],
      _reler_pendente: relerPendente,
    } as never,
  );
  if (error) logger.warn("[gcal] reserva de renovacao nao liberada; expira sozinha");
}

/**
 * Renovação dos canais de aviso do Google Agenda (rotina agendada).
 *
 * O Google encerra todo canal de push em até 7 dias e NÃO renova sozinho: sem
 * isto, uma semana depois de conectar a agenda as mudanças feitas no Google
 * param de chegar ao Brizu.
 *
 * - O banco RESERVA as conexões (brizu_reservar_renovacao_google: FOR UPDATE
 *   SKIP LOCKED + prazo): duas execuções não pegam a mesma conexão.
 * - Falhou: a conexão espera 6 h antes de nova tentativa, então conexões com
 *   problema permanente não ocupam o lote de quem funciona.
 * - O canal novo só é gravado se o registrado ainda é o lido; o antigo é
 *   cancelado no Google (watchProfessionalCalendar).
 * - A releitura fica marcada como pendente JÁ na reserva de quem vai trocar
 *   de canal e só é limpa depois de reler a agenda com sucesso (cobre avisos
 *   perdidos na troca, com o canal vencido ou se o processo morrer no meio).
 * - A liberação usa o identificador da reserva: uma execução atrasada não
 *   mexe na reserva que outra execução fez depois.
 * - Para dentro do orçamento de tempo; o que foi reservado e não processado
 *   volta para a fila.
 */
export async function renovarCanaisDoGoogle(
  opcoes: { agora?: () => number; orcamentoMs?: number } = {},
): Promise<{
  processados: number;
  renovados: number;
  relidos: number;
  falhas: number;
  semSegredo?: true;
  tempoEsgotado?: true;
}> {
  const agora = opcoes.agora ?? Date.now;
  const inicio = agora();
  const prazo = inicio + (opcoes.orcamentoMs ?? RENOVAR_ORCAMENTO_MS);
  const r = { processados: 0, renovados: 0, relidos: 0, falhas: 0 };

  // sem folga para releituras: os próximos lotes só trazem quem precisa de
  // canal novo (as pendências esperam a próxima execução, sem serem adiadas)
  let semFolga = false;
  while (r.processados < RENOVAR_MAXIMO) {
    if (agora() >= prazo) return { ...r, tempoEsgotado: true };
    const { data, error } = await supabaseAdmin.rpc("brizu_reservar_renovacao_google", {
      _vence_antes_de: new Date(agora() + RENOVAR_CANAL_ANTES_MS).toISOString(),
      _limite: RENOVAR_LOTE,
      // sem folga para reler: só quem precisa de canal novo (renovar é barato)
      _so_canal: semFolga,
    });
    if (error) throw new Error("gcal_renovar_reserva_falhou");
    const lote = (data ?? []) as unknown as Reservada[];
    if (!lote.length) return r;

    for (let i = 0; i < lote.length; i++) {
      const l = lote[i];
      if (agora() >= prazo) {
        for (const resto of lote.slice(i)) {
          await liberarRenovacao(resto, "devolver", null);
        }
        return { ...r, tempoEsgotado: true };
      }
      r.processados++;
      if (l.precisa_canal) {
        let novo: Awaited<ReturnType<typeof watchProfessionalCalendar>>;
        try {
          novo = await watchProfessionalCalendar(l.professional_id);
        } catch {
          // código fixo: a mensagem do erro pode trazer detalhe interno
          novo = { ok: false, reason: "excecao" };
        }
        if (!novo.ok) {
          r.falhas++;
          logger.warn("[gcal] canal nao renovado", {
            extra: { professionalId: l.professional_id, motivo: novo.reason },
          });
          if (novo.reason === "webhook_secret_missing") {
            // nenhum canal poderia ser aceito: devolve tudo e para
            await liberarRenovacao(l, "devolver", null);
            for (const resto of lote.slice(i + 1)) {
              await liberarRenovacao(resto, "devolver", null);
            }
            return { ...r, semSegredo: true };
          }
          await liberarRenovacao(l, "falha", null);
          continue;
        }
        r.renovados++;
      }
      const folga = prazo - agora();
      if (folga < RENOVAR_FOLGA_RELEITURA_MS) {
        // Sem folga para reler: a releitura fica pendente (já marcada na
        // reserva) e a conexão espera 10 min — não volta nesta execução, que
        // segue renovando os canais das outras deste lote (renovar é barato).
        semFolga = true;
        await liberarRenovacao(l, "ok", true);
        continue;
      }
      // cada conexão tem no máximo 40 s (não consome o orçamento das outras);
      // a leitura desiste sem gravar se passar do prazo
      const releitura = await reconcileCalendarEvents(l.professional_id, {
        prazo: Date.now() + Math.min(folga, RENOVAR_FATIA_RELEITURA_MS),
      }).catch(() => ({ ok: false as const, count: 0 }));
      if ("adiada" in releitura && releitura.adiada) {
        // outra releitura em andamento relê de novo por causa deste pedido;
        // a pendência fica como está (quem segura a trava resolve)
        await liberarRenovacao(l, "ok", null);
        continue;
      }
      if (!releitura.ok) {
        logger.warn("[gcal] releitura apos renovacao falhou; fica pendente", {
          extra: { professionalId: l.professional_id },
        });
        r.falhas++;
        // Falhou só a releitura (o canal está em dia): tenta de novo em 2 h,
        // não em 6 h — um aviso aceito pode depender dela.
        await liberarRenovacao(l, "falhaReleitura", true);
        continue;
      }
      r.relidos++;
      if (!("pendente" in releitura && releitura.pendente)) {
        // releitura final: a agenda está em dia — marca como sincronizada
        try {
          const { markGoogleCalendarSynced } =
            await import("@/lib/quest/google-calendar-api.server");
          await markGoogleCalendarSynced(l.professional_id);
        } catch {
          logger.warn("[gcal] releitura feita, mas a data da sincronizacao nao foi gravada", {
            extra: { professionalId: l.professional_id },
          });
          r.falhas++;
          // não dá por concluída: a releitura volta a ficar pendente
          await liberarRenovacao(l, "ok", true);
          continue;
        }
      }
      // a pendência é consumida (ou mantida) pela própria trava da releitura
      await liberarRenovacao(l, "ok", null);
    }
  }
  return r;
}
