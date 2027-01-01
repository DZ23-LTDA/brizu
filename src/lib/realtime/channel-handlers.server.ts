/**
 * DZ23 Realtime Orchestration — Outbox Channel Handlers
 *
 * Handlers for each outbox channel:
 * - realtime: Supabase Realtime broadcast (state invalidation)
 * - google_sync: Google Calendar outbound sync (upsert/delete events)
 * - push: Web/Android/iOS push notifications via outbox
 * - whatsapp: WhatsApp notification dispatch
 * - payment: Payment system integration (future)
 *
 * These are registered with the outbox consumer at startup.
 */

import { REGRA_NAO_RESPONDEU } from "@/lib/atendimento/aviso-de-envio";
import { OPERACIONAL, RESPOSTA } from "@/lib/atendimento/finalidade-do-envio";
import { registerChannelHandler } from "./outbox-consumer.server";
import { logEvent, logError, metricCounter, METRICS } from "./observability.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { avisoDoFuso } from "@/lib/loja/fuso-da-loja";
import { OutboxEstacionarError } from "./adiar-entrega.server";
import { OutboxDeliveryUncertainError } from "./delivery-uncertain.server";
import { entregarCampanha } from "./campanha-whatsapp.server";
import { MOTIVO_TELEFONE_FORA_DO_PADRAO, paraEnvioWhatsApp } from "@/lib/comum/phone";
import { formatPhone } from "@/lib/comum/format";
import { telefoneBrasileiro } from "@/lib/loja/contato-loja";
import { entregarAvisoDeAtraso } from "@/lib/avisos/aviso-de-atraso.server";
import { entregarAvisoDeAusencia } from "@/lib/avisos/aviso-de-ausencia-ao-cliente.server";
import { entregarAvisoDeHoraNova } from "@/lib/avisos/aviso-de-hora-nova.server";
import { avisarCancelamentoPorEmail } from "@/lib/avisos/email-de-cancelamento.server";
import { origemDoSite } from "@/lib/config/publico";
import { comCodigoEscondido } from "@/lib/link-do-horario.server";
import { linhaDeNovoParaMensagem } from "@/lib/link-de-agendamento.server";
import type { PushPayload } from "@/lib/infra/push.server";
import { avisosDaEquipe, type AgendamentoDoAviso } from "@/lib/infra/push-da-equipe.server";
import { enviarUmaVez } from "@/lib/infra/push-uma-vez.server";
import { TITULO_DO_PUSH_DO_CLIENTE, TITULO_DO_PUSH_PADRAO } from "@/lib/infra/titulos-de-push";
import {
  cancelamentoDeHorario,
  cancelamentoDeVarios,
  confirmacaoDeHorario,
} from "@/lib/atendimento/mensagens-whatsapp";
import { atendidoNoAviso } from "@/lib/atendimento/atendido-no-aviso";
import { horariosAConferir } from "@/lib/horario/horario-a-conferir.server";

// ─── Realtime Channel Handler ──────────────────────────────────────────────
//
// The Supabase Realtime channel is already triggered by the PostgreSQL
// trigger (trg_appointment_event) which emits domain_events + outbox_events.
// This handler marks the realtime outbox as "delivered" and publishes a
// Realtime broadcast event for cache invalidation.
//
// Realtime stays as transport for invalidation only — state is always
// re-queried from the server by the client.

registerChannelHandler("realtime", async (event) => {
  // Publish a Realtime broadcast for cache invalidation
  // Clients subscribe to this channel and refetch on notification
  const channel = supabaseAdmin.channel(`tenant:${event.tenant_id}:appointments`);
  try {
    const result = await channel.send({
      type: "broadcast",
      event: event.event_type,
      payload: {
        aggregate_id: event.aggregate_id,
        event_type: event.event_type,
        version: (event.payload as { version?: number }).version ?? Date.now(),
        timestamp: new Date().toISOString(),
      },
    });
    if (result !== "ok") throw new Error("realtime_delivery_failed");

    logEvent("realtime_dispatched", {
      event_type: event.event_type,
      aggregate_id: event.aggregate_id,
      tenant_id: event.tenant_id,
    });
  } finally {
    // Channel cleanup is not delivery. A cleanup failure must not resend a broadcast.
    await supabaseAdmin.removeChannel(channel).catch(() => {
      logError("realtime_channel_cleanup_failed", new Error("channel_cleanup_failed"));
    });
  }
});

// ─── Google Sync Channel Handler ───────────────────────────────────────────
//
// Handles outbound sync: creates/updates/deletes Google Calendar events
// when DZ23 appointments change. Uses google-calendar.server.ts functions.
// Loop prevention: only syncs events where source != 'google_sync'
// (i.e., don't sync back events that came FROM Google inbound sync).

registerChannelHandler("google_sync", async (event) => {
  const eventType = event.event_type;
  const payload = event.payload as {
    appointment_id?: string;
    google_event_id?: string;
    shop_id?: string;
    professional_id?: string;
    source?: string;
  };

  // Skip if this event originated from Google sync (loop prevention)
  if (payload.source === "google_sync") {
    logEvent("google_sync_skipped_loop_prevention", {
      appointment_id: payload.appointment_id,
    });
    return;
  }
  if (payload.shop_id && payload.shop_id !== event.tenant_id)
    throw new Error("outbox_shop_scope_mismatch");

  try {
    // Dynamically import to avoid circular dependencies
    const { upsertEventForAppointment, deleteEventForAppointment } =
      await import("@/lib/google/google-calendar.server");

    switch (eventType) {
      case "APPOINTMENT_CREATED":
      case "APPOINTMENT_UPDATED":
      case "APPOINTMENT_RESCHEDULED":
      case "APPOINTMENT_STATUS_CHANGED":
        if (payload.appointment_id) {
          const result = await upsertEventForAppointment(payload.appointment_id, event.tenant_id);
          if (!result.ok) {
            throw new Error(`google_upsert_failed:${result.reason ?? "unknown"}`);
          }
          await saveGoogleSyncReceipt(payload.appointment_id, event.tenant_id);
        } else throw new Error("google_sync_appointment_required");
        break;

      case "APPOINTMENT_CANCELLED":
        if (payload.appointment_id) {
          const result = await deleteEventForAppointment(payload.appointment_id, event.tenant_id);
          if (!result.ok) {
            throw new Error(`google_delete_failed:${result.reason ?? "unknown"}`);
          }
          await saveGoogleSyncReceipt(payload.appointment_id, event.tenant_id);
        } else throw new Error("google_sync_appointment_required");
        break;

      default:
        // Not a Google-syncable event
        return;
    }

    metricCounter(METRICS.GOOGLE_SYNC_SUCCESSES, 1);
    logEvent("google_sync_outbound_success", {
      event_type: eventType,
      appointment_id: payload.appointment_id,
    });
  } catch (err) {
    if (err instanceof OutboxDeliveryUncertainError) {
      logError("google_sync_reconciliation_required", new Error(err.code));
      throw err;
    }
    metricCounter(METRICS.GOOGLE_SYNC_FAILURES, 1);
    logError("google_sync_outbound_failed", err, {
      event_type: eventType,
      appointment_id: payload.appointment_id,
    });
    throw err; // Let outbox consumer handle retry
  }
});

/** R61: de quem é cada horário do aviso de vários. O que ainda se confere não leva nome. */
async function atendidosDosHorarios(
  shopId: string,
  ids: string[],
  dono: string,
): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await supabaseAdmin
    .from("appointments")
    .select("id, atendido_nome")
    .in("id", ids)
    .eq("shop_id", shopId);
  if (error) throw new Error("whatsapp_appointment_read_failed");
  const aConferir = await horariosAConferir(ids);
  return new Map(
    (data ?? []).map((h) => [
      h.id,
      atendidoNoAviso({ atendido: h.atendido_nome, dono, aConferir: aConferir.has(h.id) }),
    ]),
  );
}

/** Serviço e profissional do agendamento confirmado, para o link de agendar de novo. */
async function linhaDeNovoDoAgendamento(
  shopId: string,
  appointmentId: string | undefined,
): Promise<string | null> {
  if (!appointmentId) return null;
  try {
    const { data } = await supabaseAdmin
      .from("appointments")
      .select("service_id, professional_id")
      .eq("id", appointmentId)
      .eq("shop_id", shopId)
      .maybeSingle();
    const feito = data as { service_id: string | null; professional_id: string | null } | null;
    return await linhaDeNovoParaMensagem({
      origem: origemDoSite(),
      shopId,
      servicoId: feito?.service_id,
      profissionalId: feito?.professional_id,
    });
  } catch (e) {
    logError("whatsapp_link_de_novo_failed", e instanceof Error ? e : new Error(String(e)));
    return null;
  }
}

async function saveGoogleSyncReceipt(appointmentId: string, shopId: string): Promise<void> {
  try {
    const receipt = await supabaseAdmin
      .from("appointments")
      .update({ sync_status: "synced", last_synced_at: new Date().toISOString() })
      .eq("id", appointmentId)
      .eq("shop_id", shopId)
      .select("id")
      .maybeSingle();
    if (receipt.error || !receipt.data)
      throw new OutboxDeliveryUncertainError("google_sync_status_persistence_failed");
  } catch {
    throw new OutboxDeliveryUncertainError("google_sync_status_persistence_failed");
  }
}

/**
 * Mensagens de WhatsApp por tipo de evento — mesmas chaves do enum.
 *
 * `APPOINTMENT_STATUS_CHANGED` carrega o novo status no payload, então a
 * mensagem é escolhida por ele: mandar "seu agendamento foi cancelado" para
 * quem acabou de ser marcado como "chegou" seria pior que não mandar nada.
 */
const WHATSAPP_MESSAGES: Record<string, (quando: string, status?: string) => string | null> = {
  APPOINTMENT_CANCELLED: () =>
    "Seu agendamento foi cancelado. Para marcar outro horário, responda esta mensagem.",
  APPOINTMENT_RESCHEDULED: (quando) =>
    quando ? `Seu agendamento foi remarcado para ${quando}.` : "Seu agendamento foi remarcado.",
  APPOINTMENT_STATUS_CHANGED: (quando, status) => {
    if (status === "canceled" || status === "cancelled") {
      return "Seu agendamento foi cancelado. Para marcar outro horário, responda esta mensagem.";
    }
    if (status === "no_show") return null; // não se avisa alguém de que ele faltou
    if (status === "confirmed" && quando) {
      return `Seu agendamento está confirmado para ${quando}.`;
    }
    return null;
  },
};

// ─── Push Channel Handler ──────────────────────────────────────────────────
//
// Envia notificação Web Push para os usuários afetados (cliente e profissional).
//
// A versão anterior deste handler NÃO ENVIAVA NADA: lia `device_tokens` e
// chamava `logEvent("push_dispatched")` com o comentário "In production: route
// to FCM... For now: log the dispatch". Como o consumidor do outbox marca o
// evento como DELIVERED quando o handler retorna sem erro, todo agendamento
// criado, cancelado ou remarcado era registrado como notificação ENTREGUE sem
// que nada tivesse saído — e a métrica PUSH_DISPATCHED contava entregas
// inexistentes.
//
// Dois defeitos a mais estavam escondidos ali: `payload.client_id` é o id da
// tabela `clients` e `payload.professional_id` é o id de `professionals`,
// nenhum dos dois é um id de usuário de auth — a consulta a
// `device_tokens.user_id` jamais casaria. E `device_tokens` não é populada por
// caminho nenhum do app; quem guarda inscrição de push é `push_subscriptions`,
// que é o que `sendPushToUser` consulta.
//
// Sem PII no corpo: só o tipo do evento e o id do agendamento.

registerChannelHandler("push", async (event) => {
  const payload = event.payload as {
    appointment_id?: string;
    cliente_a_parte?: boolean;
    shop_id?: string;
    client_id?: string;
    professional_id?: string;
  };
  if (payload.shop_id && payload.shop_id !== event.tenant_id)
    throw new Error("outbox_shop_scope_mismatch");

  const { sendPushToUser, isPushConfigured } = await import("@/lib/infra/push.server");

  // Sem VAPID o envio é impossível. Falhar aqui faz o outbox reter o evento
  // (retry e, no limite, dead-letter) em vez de declarar entrega falsa.
  if (!isPushConfigured()) {
    throw new Error("push_not_configured: VAPID ausente — evento não entregue");
  }

  // client_id → id de usuário de auth. A entrada gravada pelo
  // trigger do banco (emissor único de APPOINTMENT_CREATED) só traz o id do
  // agendamento: os demais vêm do próprio agendamento, da mesma loja
  let clienteId = payload.client_id;
  // Conta que fez o agendamento logada (appointments.agendado_por, migração
  // 20261124002330): quando existe, o aviso ao CLIENTE vai para ela e NUNCA
  // para a conta ligada à ficha (a ficha antiga pode ser de outra pessoa que
  // não fez este agendamento). Lida sempre que houver o id do agendamento.
  let agendadoPor: string | null = null;
  let agendamento: AgendamentoDoAviso | null = null;
  if (payload.appointment_id) {
    const { data: ag, error: erroAg } = await supabaseAdmin
      .from("appointments")
      .select(
        "id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por",
      )
      .eq("id", payload.appointment_id)
      .eq("shop_id", event.tenant_id)
      .maybeSingle();
    if (erroAg) throw new Error("push_appointment_read_failed");
    if (!ag) {
      // agendamento removido ou de outra loja: não há a quem avisar, nem pelos
      // ids do payload (sem agendamento conferido, eles não valem)
      logEvent("push_appointment_missing", { appointment_id: payload.appointment_id });
      clienteId = undefined;
    } else {
      // cada id ausente no payload vem do agendamento (já conferido por id e loja)
      clienteId = clienteId ?? ag.client_id ?? undefined;
      agendamento = ag;
    }
    agendadoPor = ag?.agendado_por ?? null;
  }
  const userIds = new Set<string>();

  if (payload.cliente_a_parte) {
    // a hora mudou pela equipe: o cliente recebe a hora nova pelo canal "hora_nova"; daqui só sai o da equipe
  } else if (agendadoPor) {
    userIds.add(agendadoPor);
    // registra o desvio (sem o id da conta): a ficha não é avisada
    logEvent("push_cliente_por_agendado_por", { appointment_id: payload.appointment_id });
  } else if (clienteId) {
    const { data: client, error } = await supabaseAdmin
      .from("clients")
      .select("user_id, auth_user_id")
      .eq("id", clienteId)
      .eq("shop_id", event.tenant_id)
      .maybeSingle();
    if (error) throw new Error("push_client_read_failed");
    const c = client as { user_id: string | null; auth_user_id: string | null } | null;
    if (c?.user_id) userIds.add(c.user_id);
    if (c?.auth_user_id) userIds.add(c.auth_user_id);
  }

  // a equipe tem texto próprio; quem é cliente e equipe neste horário recebe só o da equipe
  const { avisos: daEquipe, aguardam } = agendamento
    ? await avisosDaEquipe(
        {
          id: event.event_id,
          tipo: event.event_type,
          lojaId: event.tenant_id,
          agendamentoId: agendamento.id,
        },
        agendamento,
      )
    : { avisos: new Map<string, PushPayload>(), aguardam: undefined };
  for (const conta of [...daEquipe.keys(), ...(aguardam ?? [])]) userIds.delete(conta);

  if (userIds.size + daEquipe.size === 0 && !aguardam) {
    // Ninguém com conta para notificar. Não é falha: não há destinatário.
    logEvent("push_no_recipient", {
      event_type: event.event_type,
      appointment_id: payload.appointment_id,
    });
    return;
  }

  const title = TITULO_DO_PUSH_DO_CLIENTE[event.event_type] ?? TITULO_DO_PUSH_PADRAO;
  const doCliente = {
    title,
    url: "/app" as const,
    tag: payload.appointment_id ?? event.event_id,
    data: { event_type: event.event_type, appointment_id: payload.appointment_id ?? null },
  };
  const { falha, ...entrega } = await enviarUmaVez(
    event.event_id,
    new Map([
      ...[...userIds].map((conta) => [conta, () => sendPushToUser(conta, doCliente)] as const),
      ...[...daEquipe].map(
        ([conta, aviso]) => [conta, () => sendPushToUser(conta, aviso, event.tenant_id)] as const,
      ),
    ]),
  );
  if (entrega.sent > 0) metricCounter(METRICS.PUSH_DISPATCHED, entrega.sent);
  logEvent("push_dispatched", {
    event_type: event.event_type,
    appointment_id: payload.appointment_id,
    ...entrega,
  });

  // a vez da equipe não chegou: o evento volta sem gastar tentativa, e quem já recebeu não recebe de novo
  if (aguardam) throw new OutboxEstacionarError("push_equipe_espera_a_vez", 30_000);
  // com certeza nada saiu para alguém: a fila repete, só para essa pessoa
  if (falha) throw falha;
});

// ─── WhatsApp Channel Handler ──────────────────────────────────────────────
//
// Também não enviava nada: buscava o telefone do cliente e chamava
// `logEvent("whatsapp_notification_dispatched")`. Mesmo efeito do push — o eve
// nto virava DELIVERED sem mensagem nenhuma ter saído.
//
// O envio real existe em `whatsapp-hub.server.ts` (`sendText`), que roteia para
// o provedor ativo da loja (Evolution ou Meta).

/** O destino sai da conversa gravada, não do evento: quem escrevesse na fila escolheria para quem o estabelecimento manda. */
async function telefoneDaConversa(conversationId: string, shopId: string): Promise<string> {
  const { data, error } = await supabaseAdmin
    .from("whatsapp_conversations")
    .select("phone")
    .eq("id", conversationId)
    .eq("shop_id", shopId)
    .maybeSingle();
  if (error) throw new Error("whatsapp_conversation_read_failed");
  if (!data?.phone) throw new Error("whatsapp_conversation_not_found");
  return data.phone;
}

/**
 * Mídia enfileirada pelo atendimento. Lê a MENSAGEM (fonte da referência do
 * arquivo; o evento não carrega URL), pula o que já saiu, gera a URL assinada
 * de curta duração só agora e envia pelo hub com a trava durável (event_id).
 * Desfecho incerto vira OutboxDeliveryUncertainError: a mensagem fica
 * "confirmação pendente" e nada é reenviado sozinho.
 */
async function entregarMidia(event: Parameters<Parameters<typeof registerChannelHandler>[1]>[0]) {
  const payload = event.payload as {
    shop_id?: unknown;
    conversation_id?: unknown;
    message_id?: unknown;
    media_type?: unknown;
    mime_type?: unknown;
    file_name?: unknown;
    caption?: unknown;
  };
  const texto = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  const shopId = texto(payload.shop_id);
  const conversationId = texto(payload.conversation_id);
  const messageId = texto(payload.message_id);
  const mediaType = payload.media_type;
  if (
    !shopId ||
    !conversationId ||
    !messageId ||
    (mediaType !== "image" &&
      mediaType !== "video" &&
      mediaType !== "document" &&
      mediaType !== "audio")
  ) {
    throw new Error("whatsapp_media_payload_invalid");
  }
  if (shopId !== event.tenant_id || messageId !== event.aggregate_id) {
    throw new Error("outbox_shop_scope_mismatch");
  }
  const mimeType = texto(payload.mime_type);
  const fileName = texto(payload.file_name);
  if (mediaType !== "audio" && (!mimeType || !fileName)) {
    throw new Error("whatsapp_media_payload_invalid");
  }

  const { data: queued, error: queuedError } = await supabaseAdmin
    .from("whatsapp_messages")
    .select("id, status, body, media_url, media_type")
    .eq("id", messageId)
    .eq("conversation_id", conversationId)
    .eq("shop_id", event.tenant_id)
    .eq("direction", "outbound")
    .maybeSingle();
  if (queuedError) throw new Error("whatsapp_media_read_failed");
  if (!queued) throw new Error("whatsapp_media_not_found");
  const mensagem = queued as {
    status: string;
    body: string | null;
    media_url: string | null;
    media_type: string | null;
  };
  // já saiu (enviada, entregue ou lida): não envia de novo nem regride o status
  // (o hub também devolveria o recibo gravado)
  if (mensagem.status === "sent" || mensagem.status === "delivered" || mensagem.status === "read")
    return;
  if (mensagem.media_type !== mediaType || !mensagem.media_url) {
    throw new Error("whatsapp_media_payload_mismatch");
  }
  // a mesma conferência do texto: a legenda inteira só está no evento, e só vale se for a da mensagem gravada
  const legenda = texto(payload.caption);
  if ((legenda && comCodigoEscondido(legenda)) !== texto(mensagem.body)) {
    throw new Error("whatsapp_media_caption_mismatch");
  }
  // o nome e o tipo também: valem os do pedido (mesmo id da mensagem). Áudio vai sem os dois
  if (mediaType !== "audio") {
    const { data: pedido, error: pedidoError } = await supabaseAdmin
      .from("whatsapp_media_pedidos")
      .select("file_name, mime_type")
      .eq("id", messageId)
      .eq("conversation_id", conversationId)
      .eq("shop_id", event.tenant_id)
      .maybeSingle();
    if (pedidoError) throw new Error("whatsapp_media_read_failed");
    if (pedido?.file_name !== fileName || pedido?.mime_type !== mimeType) {
      throw new Error("whatsapp_media_file_mismatch");
    }
  }

  // URL assinada de curta duração, só para este envio; nunca gravada
  const { createProviderHandoffUrl } = await import("@/lib/atendimento/whatsapp-media-reference");
  const url = await createProviderHandoffUrl({
    value: mensagem.media_url,
    authorizedShopId: event.tenant_id,
    storage: supabaseAdmin.storage,
  });

  const { sendMedia } = await import("@/lib/atendimento/whatsapp-hub.server");
  const result = await sendMedia({
    to: await telefoneDaConversa(conversationId, event.tenant_id),
    shopId: event.tenant_id,
    externalId: event.event_id,
    url,
    finalidade: RESPOSTA,
    midia:
      mediaType === "audio"
        ? { kind: "audio" }
        : {
            kind: mediaType,
            fileName: fileName!,
            mimetype: mimeType!,
            caption: legenda ?? undefined,
          },
  });
  if (result.status !== "sent" || !result.id) {
    throw new OutboxDeliveryUncertainError("whatsapp_media_receipt_missing");
  }

  const { data: updated, error: updateError } = await supabaseAdmin
    .from("whatsapp_messages")
    .update({ status: "sent", external_id: result.id, error: null })
    .eq("id", messageId)
    .eq("conversation_id", conversationId)
    .eq("shop_id", event.tenant_id)
    .select("id")
    .maybeSingle();
  if (updateError || !updated) {
    throw new OutboxDeliveryUncertainError("whatsapp_media_receipt_persistence_failed");
  }

  await supabaseAdmin.from("whatsapp_message_logs").insert({
    shop_id: event.tenant_id,
    conversation_id: conversationId,
    message_id: messageId,
    external_id: result.id,
    kind: `send_${mediaType}`,
    level: "info",
    source: "outbox",
    payload: { event_id: event.event_id },
  });
}

registerChannelHandler("whatsapp", async (event) => {
  const payload = event.payload as {
    appointment_id?: string;
    shop_id?: string;
    client_id?: string;
    professional_id?: string;
    starts_at?: string;
    /** Novo status em APPOINTMENT_STATUS_CHANGED — decide a mensagem. */
    status?: string;
    /** 20261124003521: o horário caiu porque o profissional saiu, e o valor pago ficou para o estabelecimento devolver */
    saida_da_equipe?: boolean;
    devolucao_com_a_loja?: boolean;
    /** Cancelados de uma vez (brizu_cancelar_do_numero): todos os inícios, o de `starts_at` incluído. */
    horarios?: string[];
    /** 20261124003691: o id de cada item de `horarios`, na mesma ordem. */
    horarios_ids?: string[];
    conversation_id?: string;
    message_id?: string;
    text?: string;
    /** Resposta de uma regra do estabelecimento (20261124003645), e não da equipe. */
    resposta_automatica?: boolean;
  };

  // Campanha (dz23_start_whatsapp_campaign enfileira no canal whatsapp):
  // consentimento conferido no envio, ritmo por loja, envio único pelo hub.
  // Nunca cai no caminho abaixo (sem modelo de texto, seria dado como entregue).
  if (event.event_type === "WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED") {
    await entregarCampanha(event);
    return;
  }

  // Mídia do atendimento (enqueue_whatsapp_media, migração 20261124002410)
  if (
    event.event_type === "WHATSAPP_REPLY_REQUESTED" &&
    (event.payload as { kind?: unknown } | null)?.kind === "media"
  ) {
    await entregarMidia(event);
    return;
  }

  if (event.event_type === "WHATSAPP_REPLY_REQUESTED") {
    if (
      !payload.shop_id ||
      !payload.conversation_id ||
      !payload.message_id ||
      typeof payload.text !== "string" ||
      !payload.text.trim()
    ) {
      throw new Error("whatsapp_reply_payload_invalid");
    }
    if (payload.shop_id !== event.tenant_id || payload.message_id !== event.aggregate_id) {
      throw new Error("outbox_shop_scope_mismatch");
    }

    const { data: queued, error: queuedError } = await supabaseAdmin
      .from("whatsapp_messages")
      .select("id, status, body")
      .eq("id", payload.message_id)
      .eq("conversation_id", payload.conversation_id)
      .eq("shop_id", event.tenant_id)
      .eq("direction", "outbound")
      .maybeSingle();
    if (queuedError) throw new Error("whatsapp_reply_read_failed");
    if (!queued) throw new Error("whatsapp_reply_not_found");
    // já saiu: não envia de novo nem regride o status
    if (["sent", "delivered", "read"].includes(queued.status)) return;
    // o banco guarda a mensagem com o código do link do horário escondido: o texto inteiro só está no evento, e só
    // vale se for o da mensagem gravada
    if (comCodigoEscondido(payload.text) !== queued.body) {
      throw new Error("whatsapp_reply_text_mismatch");
    }
    // a equipe assumiu, ou a fila ficou parada: resposta automática atrasada não sai
    if (payload.resposta_automatica) {
      const { data: vale, error } = await supabaseAdmin.rpc("brizu_resposta_automatica_vale", {
        _shop_id: event.tenant_id,
        _message_id: payload.message_id,
      });
      if (error) throw new Error("whatsapp_reply_read_failed");
      if (!vale) {
        const { error: semRegistro } = await supabaseAdmin
          .from("whatsapp_messages")
          .update({ status: "failed", error: REGRA_NAO_RESPONDEU })
          .eq("id", payload.message_id)
          .eq("shop_id", event.tenant_id)
          .eq("status", "queued");
        if (semRegistro) throw new Error("whatsapp_failure_state_persistence_failed");
        return;
      }
    }

    const { sendText } = await import("@/lib/atendimento/whatsapp-hub.server");
    const result = await sendText({
      to: await telefoneDaConversa(payload.conversation_id, event.tenant_id),
      text: payload.text,
      shopId: event.tenant_id,
      externalId: event.event_id,
      deliveryRetries: 0,
      finalidade: RESPOSTA,
    });
    if (result.status !== "sent" || !result.id) {
      throw new OutboxDeliveryUncertainError("whatsapp_delivery_receipt_missing");
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .from("whatsapp_messages")
      .update({ status: "sent", external_id: result.id, error: null })
      .eq("id", payload.message_id)
      .eq("conversation_id", payload.conversation_id)
      .eq("shop_id", event.tenant_id)
      .select("id")
      .maybeSingle();
    if (updateError || !updated) {
      throw new OutboxDeliveryUncertainError("whatsapp_reply_receipt_persistence_failed");
    }

    await supabaseAdmin.from("whatsapp_message_logs").insert({
      shop_id: event.tenant_id,
      conversation_id: payload.conversation_id,
      message_id: payload.message_id,
      external_id: result.id,
      kind: "send_text",
      level: "info",
      source: "outbox",
      payload: { event_id: event.event_id },
    });
    return;
  }

  if (!payload.client_id || !payload.shop_id) return;
  if (payload.shop_id !== event.tenant_id) throw new Error("outbox_shop_scope_mismatch");

  const { data: client, error: clientError } = await supabaseAdmin
    .from("clients")
    .select("phone, name, telefone_em_conciliacao")
    .eq("id", payload.client_id)
    .eq("shop_id", event.tenant_id)
    .maybeSingle();
  if (clientError) throw new Error("whatsapp_client_read_failed");

  // a hora da mensagem é a da loja. Nada foi enviado ainda: sem o fuso, a fila tenta de novo
  const { data: loja, error: erroLoja } = await supabaseAdmin
    .from("shops")
    .select("name, timezone, phone")
    .eq("id", event.tenant_id)
    .maybeSingle();
  if (erroLoja || !loja?.timezone) throw new Error("whatsapp_shop_read_failed");
  const quando = payload.starts_at
    ? formatDateTimeLocal(payload.starts_at, loja.timezone) +
      avisoDoFuso(payload.starts_at, loja.timezone)
    : "";

  // o profissional saiu (20261124003521): quem o WhatsApp não alcança recebe a mesma informação por e-mail
  const numeroDaLoja = payload.devolucao_com_a_loja ? telefoneBrasileiro(loja.phone) : null;
  const devolucao = payload.devolucao_com_a_loja
    ? { telefone: numeroDaLoja ? formatPhone(numeroDaLoja.slice(2)) : null }
    : undefined;
  const avisarPorEmail = async () =>
    payload.saida_da_equipe !== true || payload.appointment_id === undefined
      ? "nao_se_aplica"
      : avisarCancelamentoPorEmail({
          appointmentId: payload.appointment_id,
          loja: loja.name ?? "empresa",
          quando,
          devolucao,
          chave: event.event_id,
        });

  // a ficha guarda a forma nacional (F23, 20261124002390): o 55 é posto no
  // envio; ficha fora do padrão não recebe e o motivo fica registrado
  const telefoneDaFicha = (client as { phone: string | null } | null)?.phone;
  const phone = paraEnvioWhatsApp(telefoneDaFicha);
  if (!phone) {
    const porEmail = await avisarPorEmail();
    if (porEmail === "falhou") throw new Error("cancelamento_email_delivery_failed");
    if (porEmail === "enviado") return;
    if (telefoneDaFicha) {
      logEvent("whatsapp_skipped_phone", {
        event_type: event.event_type,
        motivo: MOTIVO_TELEFONE_FORA_DO_PADRAO,
      });
    }
    return;
  }

  // mudança de status pela equipe (enfileirada pelo gatilho, migração 001510):
  // texto completo com o nome do cliente e da loja; os demais eventos usam o modelo curto
  let text = WHATSAPP_MESSAGES[event.event_type]?.(quando, payload.status);
  // só a confirmação e o cancelamento levam nome: os outros status não leem o horário
  const avisaComNome = payload.status === "confirmed" || payload.status === "canceled";
  if (event.event_type === "APPOINTMENT_STATUS_CHANGED" && avisaComNome) {
    const nomeLoja = loja.name ?? "empresa";
    const daFicha = client?.name ?? "";
    // R61: o horário de outra pessoa diz de quem é. Nada saiu ainda: sem a leitura, a fila
    // tenta de novo
    const id = payload.appointment_id;
    const { data: doAtendido, error: erroDoAtendido } = id
      ? await supabaseAdmin
          .from("appointments")
          .select("atendido_nome")
          .eq("id", id)
          .eq("shop_id", event.tenant_id)
          .maybeSingle()
      : { data: null, error: null };
    if (erroDoAtendido) throw new Error("whatsapp_appointment_read_failed");
    // sem nome nenhum: o número pode ser de outra pessoa (3411, o nome foi digitado por quem
    // marcou) ou o horário pode ser de quem usava o número antes (3278)
    const aConferir = client?.telefone_em_conciliacao === true;
    const semNome = aConferir || (id ? (await horariosAConferir([id])).has(id) : false);
    const nome = semNome ? "" : daFicha;
    const atendido = atendidoNoAviso({
      atendido: (doAtendido as { atendido_nome?: string | null } | null)?.atendido_nome,
      dono: daFicha,
      aConferir: semNome,
    });
    if (payload.status === "confirmed") {
      const deNovo = await linhaDeNovoDoAgendamento(event.tenant_id, payload.appointment_id);
      text = confirmacaoDeHorario({ nome, aConferir, loja: nomeLoja, quando, deNovo, atendido });
    } else if (payload.status === "canceled") {
      // cancelado pelo sistema, sem pagamento: conta no limite do número, senão marcar e não pagar mandaria
      // mensagem à vontade para outra pessoa (3411). O cancelamento feito pela equipe sempre sai
      if (payload.appointment_id) {
        const { data: horario, error: erroDoHorario } = await supabaseAdmin
          .from("appointments")
          .select("cancellation_reason")
          .eq("id", payload.appointment_id)
          .eq("shop_id", event.tenant_id)
          .maybeSingle();
        if (erroDoHorario) throw new Error("whatsapp_appointment_read_failed");
        if (horario?.cancellation_reason === "pagamento_online_nao_concluido") {
          const { avisoDaReservaLiberado } = await import("@/lib/appointment-delivery.server");
          if (!(await avisoDaReservaLiberado(payload.appointment_id, "sem_pagamento"))) return;
        }
      }
      const varios = payload.horarios ?? [];
      if (varios.length > 1) {
        // evento enfileirado antes da 3691 não traz os ids: sai só com as datas
        const ids = aConferir ? [] : (payload.horarios_ids ?? []);
        const deQuem = await atendidosDosHorarios(event.tenant_id, ids, daFicha);
        text = cancelamentoDeVarios({
          nome,
          loja: nomeLoja,
          horarios: varios.map((h, i) => ({
            quando: formatDateTimeLocal(h, loja.timezone) + avisoDoFuso(h, loja.timezone),
            atendido: deQuem.get(ids[i] ?? ""),
          })),
        });
      } else {
        text = cancelamentoDeHorario({ nome, loja: nomeLoja, quando, devolucao, atendido });
      }
    }
  }
  // outro status mantém o modelo curto (que devolve null quando não se avisa)
  if (!text) {
    logEvent("whatsapp_skipped_no_template", { event_type: event.event_type });
    return;
  }

  // O transporte consulta o provider vivo e aplica o resultado com CAS. O
  // cache shops.whatsapp_status não participa do gate: pode estar atrasado.
  // Falha anterior ao envio permite retry pelo outbox. Resultado externo
  // incerto conserva PROCESSING para reconciliação, sem reenvio automático.
  // número que saiu da conta da pessoa: nada a tentar de novo até a equipe confirmar o telefone
  const { MOTIVO_NUMERO_SAIU, motivoDeBloqueio } =
    await import("@/lib/atendimento/portao-do-envio.server");
  if ((await motivoDeBloqueio(payload.shop_id, OPERACIONAL, phone)) === MOTIVO_NUMERO_SAIU) {
    logEvent("whatsapp_skipped_phone", {
      event_type: event.event_type,
      motivo: MOTIVO_NUMERO_SAIU,
    });
    return;
  }
  const { sendText } = await import("@/lib/atendimento/whatsapp-hub.server");
  let result: Awaited<ReturnType<typeof sendText>>;
  try {
    result = await sendText({
      to: phone,
      text,
      shopId: payload.shop_id,
      externalId: event.event_id,
      deliveryRetries: 0,
      finalidade: OPERACIONAL,
    });
  } catch (erro) {
    // desfecho incerto pode ter chegado: aí não se avisa duas vezes
    if (!(erro instanceof OutboxDeliveryUncertainError) && (await avisarPorEmail()) === "enviado")
      return;
    throw erro;
  }
  if (result.status !== "sent")
    throw new OutboxDeliveryUncertainError("whatsapp_delivery_receipt_missing");
  if (
    event.event_type === "APPOINTMENT_STATUS_CHANGED" &&
    payload.status === "confirmed" &&
    payload.appointment_id
  ) {
    // carimbo de contabilidade: o gatilho ignora (não vira novo evento)
    const { error: erroCarimbo } = await supabaseAdmin
      .from("appointments")
      .update({ confirmation_sent_at: new Date().toISOString() })
      .eq("id", payload.appointment_id)
      .eq("shop_id", event.tenant_id)
      .is("confirmation_sent_at", null);
    if (erroCarimbo) logError("whatsapp_confirmation_stamp_failed", new Error(erroCarimbo.message));
  }

  logEvent("whatsapp_notification_sent", {
    event_type: event.event_type,
    appointment_id: payload.appointment_id,
  });
});

// ─── Lista de espera ───────────────────────────────────────────────────────
//
// Vaga aberta por cancelamento (enfileirada pelo gatilho de status, migração
// 001510): oferece aos primeiros da lista de espera, uma vez (falha de envio
// fica no log e não gera nova tentativa — ver lista-espera.server.ts).

registerChannelHandler("lista_espera", async (event) => {
  // o gatilho manda também o horário e o profissional; vale o que está no banco agora
  const p = event.payload as { shop_id?: string; appointment_id?: string };
  if (!p.shop_id || !p.appointment_id) throw new Error("lista_espera_payload_invalid");
  if (p.shop_id !== event.tenant_id) throw new Error("outbox_shop_scope_mismatch");
  const { oferecerVagaParaListaDeEspera } = await import("@/lib/lista-espera.server");
  const r = await oferecerVagaParaListaDeEspera({
    shopId: p.shop_id,
    appointmentId: p.appointment_id,
  });
  // sem nova tentativa por falha de envio: repetir ofereceria a vaga a mais gente
  logEvent("lista_espera_oferecida", { shop_id: p.shop_id, ofertas: r.offered, falhas: r.falhas });
});

// ─── Payment Channel Handler (future) ─────────────────────────────────────

// Nenhum emissor usa o canal "payment" hoje (os emissores em booking-core,
// whatsapp-booking pedem apenas google_sync, push e
// whatsapp). O handler antigo apenas logava e retornava, o que faria qualquer
// evento de pagamento futuro ser marcado como ENTREGUE sem integração nenhuma.
// Falhar explicitamente é o comportamento honesto: o evento fica visível em
// dead_letter_events em vez de sumir.
// ─── Atraso do profissional ────────────────────────────────────────────────
//
// Uma linha por cliente movido (brizu_avisar_atraso, 20261124003527), no lugar do aviso genérico do aparelho.

registerChannelHandler("atraso", async (event) => {
  const { horarios } = event.payload as { horarios?: { id: string; para: string }[] };
  if (!horarios?.length || horarios[0]!.id !== event.aggregate_id)
    throw new Error("atraso_payload_invalid");
  const desfecho = await entregarAvisoDeAtraso({
    eventoId: event.event_id,
    lojaId: event.tenant_id,
    horarios,
  });
  logEvent("atraso_avisado", { appointment_id: event.aggregate_id, desfecho });
});

// ─── Hora nova dada pela equipe ────────────────────────────────────────────
//
// O gatilho do histórico (20261124003529) enfileira uma linha quando a equipe muda a hora do atendimento.

registerChannelHandler("hora_nova", async (event) => {
  const { de, para } = event.payload as { de?: string | null; para?: string };
  if (de === undefined || !para) throw new Error("hora_nova_payload_invalid");
  const desfecho = await entregarAvisoDeHoraNova({
    eventoId: event.event_id,
    lojaId: event.tenant_id,
    atendimento: event.aggregate_id,
    de,
    para,
  });
  logEvent("hora_nova_avisada", { appointment_id: event.aggregate_id, desfecho });
});

// O gatilho do histórico e "Oferecer novo horário" (20261124003564) juntam os horários da pessoa numa linha só.
registerChannelHandler("ausencia", async (event) => {
  const { ausencia, horarios } = event.payload as {
    ausencia?: string;
    horarios?: Array<{ id: string; oferta: boolean }>;
  };
  if (!ausencia || !horarios?.length) throw new Error("ausencia_payload_invalid");
  const desfecho = await entregarAvisoDeAusencia({
    eventoId: event.event_id,
    lojaId: event.tenant_id,
    ausencia,
    horarios,
  });
  logEvent("ausencia_avisada", { appointment_id: event.aggregate_id, desfecho });
});

registerChannelHandler("payment", async (event) => {
  throw new Error(
    `payment_channel_sem_integracao: evento ${event.event_type} nao pode ser entregue`,
  );
});

// ─── Registration Log ──────────────────────────────────────────────────────

logEvent("outbox_channel_handlers_registered", {
  channels: ["realtime", "google_sync", "push", "whatsapp", "payment"],
});

// ─── Google Contatos ────────────────────────────────────────────────────────
//
// Cada cliente da loja vira um contato no Google do dono (People API).
// Erro temporário do Google lança exceção → a fila tenta de novo com espera.
// Sem escopo, sem token ou cliente arquivado → entregue sem fazer nada.

registerChannelHandler("google_contacts", async (event) => {
  // payload nulo ou que não é objeto também é pedido inválido (não TypeError)
  const bruto = event.payload as unknown;
  const payload = (bruto && typeof bruto === "object" ? bruto : {}) as {
    client_id?: string;
    professional_id?: string;
  };
  // O pedido precisa ser coerente: o cliente é o próprio agregado do evento.
  // A loja (tenant) do evento é conferida contra a do cliente na sincronização.
  if (
    typeof payload.client_id !== "string" ||
    typeof payload.professional_id !== "string" ||
    !payload.client_id ||
    !payload.professional_id ||
    payload.client_id !== event.aggregate_id
  ) {
    // Pedido inválido não é "entregue": vai para a lista de falhas da fila.
    logEvent("google_contacts_payload_invalido", { event_id: event.event_id });
    throw new Error("google_contacts_payload_invalido");
  }
  const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
  const resultado = await sincronizarClienteNoGoogle(
    payload.client_id,
    payload.professional_id,
    event.tenant_id,
  );
  logEvent("google_contacts_sincronizado", {
    aggregate_id: event.aggregate_id,
    tenant_id: event.tenant_id,
    resultado,
  });
  // A importação dos clientes antigos também anda junto com a fila (próximo
  // lote), além da rotina agendada — só depois de uma sincronização de
  // verdade (cliente ignorado ou sem conexão não dispara nada). Falha aqui
  // não desfaz o contato salvo.
  if (resultado !== "criado" && resultado !== "atualizado") return;
  try {
    const gcal = await import("@/lib/quest/google-calendar-api.server");
    await gcal.enfileirarContatosDaLoja(payload.professional_id);
  } catch {
    logEvent("google_contacts_proximo_lote_falhou", { tenant_id: event.tenant_id });
  }
});
