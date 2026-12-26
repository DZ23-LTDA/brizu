/**
 * DZ23 Realtime Orchestration — Transactional Outbox Consumer/Worker
 *
 * Claims PENDING outbox events and delivers to external channels.
 * Uncertain PROCESSING events require reconciliation before another attempt;
 * the ones whose delivery never started go back to PENDING (devolverNaoIniciados).
 * Implements: retry, exponential backoff, jitter, max attempts, dead-letter.
 *
 * Channels: realtime, google_sync, push, whatsapp, payment
 *
 * Usage: Can be invoked from:
 * - A cron/scheduled route (e.g., /api/cron/outbox-process)
 * - A Nitro server plugin that runs on interval
 * - Directly from a server function for immediate dispatch
 */

import { jsonOu } from "@/integrations/supabase/types-helpers";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json, TablesInsert, TablesUpdate } from "@/integrations/supabase/types";
import { logEvent, logError, metricCounter, METRICS } from "./observability.server";
import { isDomainEventType, type OutboxChannel } from "./event-types";
import { OutboxDeliveryUncertainError } from "./delivery-uncertain.server";
import { OutboxAdiarEntregaError, OutboxEstacionarError } from "./adiar-entrega.server";
import { avisoDeEnvio } from "@/lib/atendimento/aviso-de-envio";
import { motivoPermanente } from "./erro-permanente";

// ─── Retry Policy ───────────────────────────────────────────────────────────

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 1_000; // 1s
const MAX_DELAY_MS = 60_000; // 60s
const JITTER_MAX_MS = 500; // 0–500ms jitter

/**
 * Exponential backoff with jitter.
 * attempt 1 → 1s + jitter, attempt 2 → 2s, attempt 3 → 4s, etc.
 */
export function calculateBackoff(attempt: number): number {
  const exp = Math.min(BASE_DELAY_MS * Math.pow(2, attempt - 1), MAX_DELAY_MS);
  const jitter = Math.floor(Math.random() * JITTER_MAX_MS);
  return exp + jitter;
}

// ─── Channel Handlers ───────────────────────────────────────────────────────

type ChannelHandler = (event: {
  id: string;
  tenant_id: string;
  event_id: string;
  event_type: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
  /** Token da reserva desta linha do outbox (as RPCs de campanha o exigem). */
  claim_token?: string | null;
}) => Promise<void>;

const channelHandlers: Map<OutboxChannel, ChannelHandler> = new Map();

/**
 * Register a handler for a specific outbox channel.
 */
export function registerChannelHandler(channel: OutboxChannel, handler: ChannelHandler): void {
  channelHandlers.set(channel, handler);
  logEvent("outbox_channel_registered", { channel });
}

// ─── Core Consumer Loop ─────────────────────────────────────────────────────

interface OutboxRow {
  id: string;
  tenant_id: string;
  event_id: string;
  event_type: string;
  aggregate_id: string;
  channel: string;
  payload: Record<string, unknown>;
  attempt_count: number;
  max_attempts: number;
  claim_token?: string | null;
}

/**
 * Códigos cujo texto do PostgREST/Postgres não carrega valores de linha (função
 * ausente no cache de schema, permissão, tempo esgotado, conexão). Nos demais
 * (ex.: 23505 traz "Key (col)=(valor)"), só o código vai para o log.
 */
const CODIGOS_COM_MENSAGEM_SEGURA = new Set([
  "PGRST000",
  "PGRST001",
  "PGRST002",
  "PGRST202",
  "PGRST203",
  "42501",
  "42883",
  "57014",
  "57P01",
  "53300",
]);

/**
 * Claim a batch of PENDING outbox events (atomic claim-and-process pattern).
 * Uses a single UPDATE ... RETURNING to claim events atomically.
 */
async function claimBatch(batchSize: number): Promise<OutboxRow[]> {
  // A RPC usa FOR UPDATE SKIP LOCKED dentro de uma única transação. O antigo
  // update via PostgREST selecionava e atualizava em etapas concorrentes, o que
  // permitia dois consumidores entregarem o mesmo evento externo.
  const { data, error } = await supabaseAdmin.rpc("claim_outbox_events", {
    p_batch_size: Math.max(1, Math.min(batchSize, 100)),
  });

  if (error) {
    // Sem o código do PostgREST/Postgres a falha fica invisível: 74 minutos
    // seguidos de outbox_claim_persistence_failed (2026-11-27) sem dizer se era
    // a API fora do ar, o cache de schema sem a função ou permissão. Sempre o
    // código; o texto do banco só nos códigos da lista acima (sem dados de linha).
    const e = error as { code?: string; message?: string; hint?: string | null };
    // Sem código: falha de transporte (API fora do ar, rede); o texto é do
    // cliente HTTP ("fetch failed") e não carrega dados de linha.
    const codigo = e.code?.trim() || "sem_codigo";
    const seguro = codigo === "sem_codigo" || CODIGOS_COM_MENSAGEM_SEGURA.has(codigo);
    logError("outbox_claim_failed", undefined, {
      code: codigo,
      db_message: seguro ? (e.message ?? "").slice(0, 200) : undefined,
      hint: seguro && e.hint ? e.hint.slice(0, 200) : undefined,
    });
    throw new Error("outbox_claim_persistence_failed");
  }

  return (data ?? []) as unknown as OutboxRow[];
}

async function saveState(row: OutboxRow, patch: TablesUpdate<"outbox_events">): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("outbox_events")
    .update(patch)
    .eq("id", row.id)
    .eq("tenant_id", row.tenant_id)
    .eq("status", "PROCESSING")
    .select("id")
    .maybeSingle();
  if (error || !data) throw new Error("outbox_state_persistence_failed");
}

async function saveDeadLetter(data: TablesInsert<"dead_letter_events">): Promise<void> {
  const result = await supabaseAdmin.from("dead_letter_events").insert(data).select("id").single();
  if (result.error || !result.data) throw new Error("outbox_dead_letter_persistence_failed");
}

/** `error` é a frase que a equipe lê; o código fica em last_error e na dead-letter. */
async function markLinkedWhatsAppMessageFailed(row: OutboxRow, error: string): Promise<void> {
  if (row.event_type !== "WHATSAPP_REPLY_REQUESTED") return;
  const messageId = row.payload.message_id;
  const conversationId = row.payload.conversation_id;
  if (typeof messageId !== "string" || typeof conversationId !== "string") return;

  const { error: messageError } = await supabaseAdmin
    .from("whatsapp_messages")
    .update({ status: "failed", error })
    .eq("id", messageId)
    .eq("conversation_id", conversationId)
    .eq("shop_id", row.tenant_id)
    .eq("status", "queued");
  if (messageError) throw new Error("whatsapp_failure_state_persistence_failed");
}

async function markLinkedWhatsAppMessageUncertain(row: OutboxRow, error: string): Promise<void> {
  if (row.event_type !== "WHATSAPP_REPLY_REQUESTED") return;
  const messageId = row.payload.message_id;
  const conversationId = row.payload.conversation_id;
  if (typeof messageId !== "string" || typeof conversationId !== "string") return;

  const { error: messageError } = await supabaseAdmin
    .from("whatsapp_messages")
    .update({ error: `delivery_confirmation_pending:${error}` })
    .eq("id", messageId)
    .eq("conversation_id", conversationId)
    .eq("shop_id", row.tenant_id)
    .eq("status", "queued");
  if (messageError) throw new Error("whatsapp_uncertain_state_persistence_failed");
}

/**
 * Prazo de um evento. Acima do pior envio normal (mídia no WhatsApp, 30 s, mais
 * as leituras) e abaixo da reserva (2 min): um destino mudo não prende o lote.
 */
export const PRAZO_DO_EVENTO_MS = 90_000;

/** Os eventos de campanha marcam o início e voltam à fila pelas RPCs deles. */
const EVENTO_DE_CAMPANHA = "WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED";
const ehCampanha = (row: OutboxRow) => row.event_type === EVENTO_DE_CAMPANHA;

/** Quem volta para a fila sem ter entregado pode começar de novo. */
const deVoltaAFila = (row: OutboxRow) =>
  ehCampanha(row)
    ? { status: "PENDING" as const }
    : { status: "PENDING" as const, delivery_started_at: null };

/**
 * Marca que a entrega começou, só se a linha ainda é desta reserva. É o que deixa
 * devolver à fila, sem risco de mensagem em dobro, a linha que ninguém começou.
 */
async function comecarEntrega(row: OutboxRow): Promise<boolean> {
  if (ehCampanha(row)) return true;
  const { data, error } = await supabaseAdmin
    .from("outbox_events")
    .update({ delivery_started_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("tenant_id", row.tenant_id)
    .eq("status", "PROCESSING")
    .eq("claim_token", row.claim_token ?? "")
    .is("delivery_started_at", null)
    .select("id")
    .maybeSingle();
  if (error) throw new Error("outbox_start_persistence_failed");
  return data !== null;
}

/**
 * Devolve à fila os eventos reservados por um processador que caiu ou se atrasou
 * antes de começar a entrega. Falha aqui não impede o lote.
 */
async function devolverNaoIniciados(): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("outbox_events")
    .update({ status: "PENDING", claim_token: null, claimed_at: null, lease_expires_at: null })
    .eq("status", "PROCESSING")
    .neq("event_type", EVENTO_DE_CAMPANHA)
    .is("delivery_started_at", null)
    .lt("lease_expires_at", new Date().toISOString())
    .select("id");
  if (error) logError("outbox_resume_failed", new Error("outbox_resume_failed"));
  else if (data.length > 0) logEvent("outbox_resumed", { count: data.length });
}

/** Vencido o prazo, não se sabe se o provedor agiu: fica para reconciliar, sem reenvio. */
async function comPrazo(entrega: Promise<void>): Promise<void> {
  let relogio: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      entrega,
      new Promise<never>((_, reject) => {
        relogio = setTimeout(
          () => reject(new OutboxDeliveryUncertainError("event_deadline_exceeded")),
          PRAZO_DO_EVENTO_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(relogio);
  }
}

/**
 * Process a single outbox event through its channel handler.
 * On failure: increments attempt_count, sets next_attempt_at with backoff,
 * or moves to DEAD_LETTER if max_attempts exceeded.
 */
async function processEvent(row: OutboxRow): Promise<void> {
  const channel = row.channel as OutboxChannel;
  const handler = channelHandlers.get(channel);

  if (!(await comecarEntrega(row))) {
    logEvent("outbox_claim_lost", { event_id: row.event_id, channel });
    return;
  }

  if (!handler) {
    // Canal sem handler NÃO é entrega. Antes isto marcava DELIVERED "no-op",
    // ou seja, um evento que ninguém processou ficava indistinguível de um
    // evento entregue — e sumia do monitoramento. Retry não ajuda (o handler
    // não vai aparecer sozinho), então vai direto para dead-letter, onde fica
    // visível.
    const semHandler = `no_handler_registered: canal ${channel}`;

    if (isDomainEventType(row.event_type)) {
      await saveDeadLetter({
        tenant_id: row.tenant_id,
        outbox_event_id: row.id,
        event_type: row.event_type,
        payload: jsonOu(row.payload as Json, {}),
        error: semHandler,
        attempt_count: row.attempt_count,
      });
    }

    await saveState(row, {
      status: "DEAD_LETTER",
      last_error: semHandler,
      processed_at: new Date().toISOString(),
    });

    metricCounter(METRICS.OUTBOX_DEAD_LETTER, 1);
    logError("outbox_no_handler", new Error(semHandler), {
      event_id: row.event_id,
      channel,
    });
    return;
  }

  try {
    await comPrazo(
      handler({
        id: row.id,
        tenant_id: row.tenant_id,
        event_id: row.event_id,
        event_type: row.event_type,
        aggregate_id: row.aggregate_id,
        payload: row.payload,
        claim_token: row.claim_token ?? null,
      }),
    );
  } catch (err) {
    // The provider may already have acted. A new delivery attempt is unsafe.
    if (err instanceof OutboxDeliveryUncertainError) throw err;
    const errorMsg = err instanceof Error ? err.message : String(err);

    // Sem quem entregue ainda: estaciona (PENDING mais tarde), sem gastar
    // tentativa, sem lista de falhas e nunca como entregue.
    if (err instanceof OutboxEstacionarError) {
      const nextAttempt = new Date(Date.now() + err.atrasoMinimoMs).toISOString();
      await saveState(row, {
        ...deVoltaAFila(row),
        next_attempt_at: nextAttempt,
        last_error: errorMsg,
      });
      logEvent("outbox_estacionado", {
        event_id: row.event_id,
        channel,
        event_type: row.event_type,
        next_attempt_at: nextAttempt,
      });
      return;
    }
    // Erro permanente (configuração ausente ou dado que não existe mais): nenhuma
    // retentativa resolve, e cada uma gastaria uma vaga do lote. Vai direto para
    // a dead-letter, com o motivo, onde quem opera vê.
    const permanente = motivoPermanente(errorMsg);
    if (permanente) {
      if (isDomainEventType(row.event_type)) {
        await saveDeadLetter({
          tenant_id: row.tenant_id,
          outbox_event_id: row.id,
          event_type: row.event_type,
          payload: jsonOu(row.payload as Json, {}),
          error: permanente,
          attempt_count: row.attempt_count,
        });
      }
      await markLinkedWhatsAppMessageFailed(row, avisoDeEnvio(errorMsg));
      await saveState(row, {
        status: "DEAD_LETTER",
        last_error: permanente,
        next_attempt_at: null,
        processed_at: new Date().toISOString(),
      });
      metricCounter(METRICS.OUTBOX_DEAD_LETTER, 1);
      logError("outbox_dead_letter_permanente", err, {
        event_id: row.event_id,
        channel,
        motivo: permanente,
      });
      return;
    }

    const newAttempt = row.attempt_count + 1;

    if (newAttempt >= Math.min(row.max_attempts, MAX_ATTEMPTS)) {
      // Move to dead letter (event_type is enforced by the Postgres enum;
      // guard narrows the locally-typed string without weakening the insert).
      if (isDomainEventType(row.event_type)) {
        await saveDeadLetter({
          tenant_id: row.tenant_id,
          outbox_event_id: row.id,
          event_type: row.event_type,
          payload: jsonOu(row.payload as Json, {}),
          error: errorMsg,
          attempt_count: newAttempt,
        });
      } else {
        logError("dead_letter_unknown_event_type", {
          outbox_event_id: row.id,
          event_type: row.event_type,
        });
      }

      await markLinkedWhatsAppMessageFailed(row, avisoDeEnvio(errorMsg));

      await saveState(row, {
        status: "DEAD_LETTER",
        attempt_count: newAttempt,
        last_error: errorMsg,
        processed_at: new Date().toISOString(),
      });

      metricCounter(METRICS.OUTBOX_DEAD_LETTER, 1);
      logError("outbox_dead_letter", err, {
        event_id: row.event_id,
        channel,
        attempt_count: newAttempt,
      });
    } else {
      // Retry with backoff (nunca antes do prazo pedido por quem adiou)
      const delay = Math.max(
        calculateBackoff(newAttempt),
        err instanceof OutboxAdiarEntregaError ? err.atrasoMinimoMs : 0,
      );
      const nextAttempt = new Date(Date.now() + delay).toISOString();

      await saveState(row, {
        ...deVoltaAFila(row),
        attempt_count: newAttempt,
        next_attempt_at: nextAttempt,
        last_error: errorMsg,
      });

      metricCounter(METRICS.OUTBOX_RETRY, 1);
      logEvent("outbox_retry_scheduled", {
        event_id: row.event_id,
        channel,
        attempt: newAttempt,
        next_attempt_at: nextAttempt,
      });
    }
    return;
  }

  // A successful external effect with a failed acknowledgement is uncertain.
  // Keep PROCESSING for reconciliation; never turn this storage error into a resend.
  await saveState(row, { status: "DELIVERED", processed_at: new Date().toISOString() });
  metricCounter(METRICS.OUTBOX_PROCESSED, 1);
  logEvent("outbox_delivered", { event_id: row.event_id, channel, event_type: row.event_type });
}

/**
 * Process one batch of outbox events.
 * Called from cron, server plugin, or direct invocation.
 *
 * @param batchSize Number of events to process per batch (default 10)
 * @returns Number of events processed
 */
/**
 * Fecha entregas de campanha que começaram e ficaram sem desfecho registrado
 * (o ack ou o fail falhou depois do envio): o claim não as retoma, porque o
 * envio já começou. A função do banco usa a trava do hub (enviado -> ack com o
 * recibo; falhou -> fail) e nunca reenvia. Falha aqui não impede o lote.
 */
async function reconciliarCampanhas(): Promise<void> {
  type RpcSolto = (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
  try {
    const { data, error } = await (supabaseAdmin.rpc as unknown as RpcSolto).call(
      supabaseAdmin,
      "brizu_reconciliar_campanhas_whatsapp",
      { _limite: 100 },
    );
    if (error) {
      logError("outbox_campaign_reconcile_failed", new Error("campaign_reconcile_failed"));
      return;
    }
    if (typeof data === "number" && data > 0) {
      logEvent("outbox_campaign_reconciled", { count: data });
    }
  } catch (e) {
    logError("outbox_campaign_reconcile_failed", e);
  }
}

export async function processOutboxBatch(batchSize: number = 10): Promise<number> {
  await reconciliarCampanhas();
  await devolverNaoIniciados();
  const batch = await claimBatch(batchSize);
  if (batch.length === 0) return 0;

  logEvent("outbox_batch_started", { count: batch.length });

  // Process events sequentially to avoid overwhelming external APIs
  let persistenceFailed = false;
  for (const row of batch) {
    try {
      await processEvent(row);
    } catch (error) {
      persistenceFailed = true;
      if (error instanceof OutboxDeliveryUncertainError) {
        await markLinkedWhatsAppMessageUncertain(row, error.code).catch((stateError) => {
          logError("outbox_uncertain_message_state_failed", stateError, {
            event_id: row.event_id,
            channel: row.channel,
          });
        });
      }
      logError("outbox_reconciliation_required", new Error("outbox_persistence_failed"), {
        event_id: row.event_id,
        channel: row.channel,
        reason:
          error instanceof OutboxDeliveryUncertainError ? error.code : "outbox_persistence_failed",
      });
    }
  }
  if (persistenceFailed) throw new Error("outbox_batch_persistence_failed");

  return batch.length;
}

/**
 * Get outbox stats for observability/health checks.
 */
export async function getOutboxStats(): Promise<{
  pending: number;
  processing: number;
  failed: number;
  dead_letter: number;
}> {
  const { count: pending, error: pendingError } = await supabaseAdmin
    .from("outbox_events")
    .select("*", { count: "exact", head: true })
    .eq("status", "PENDING");

  const { count: processing, error: processingError } = await supabaseAdmin
    .from("outbox_events")
    .select("*", { count: "exact", head: true })
    .eq("status", "PROCESSING");

  const { count: failed, error: failedError } = await supabaseAdmin
    .from("outbox_events")
    .select("*", { count: "exact", head: true })
    .eq("status", "FAILED");

  const { count: deadLetter, error: deadLetterError } = await supabaseAdmin
    .from("dead_letter_events")
    .select("*", { count: "exact", head: true });

  if (
    pendingError ||
    processingError ||
    failedError ||
    deadLetterError ||
    [pending, processing, failed, deadLetter].some((value) => value == null)
  ) {
    throw new Error("outbox_stats_unavailable");
  }

  return {
    pending: pending ?? 0,
    processing: processing ?? 0,
    failed: failed ?? 0,
    dead_letter: deadLetter ?? 0,
  };
}
