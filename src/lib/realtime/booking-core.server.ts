/**
 * DZ23 Realtime Orchestration — Unified Booking Core
 *
 * Reserva de CONVIDADO (hoje, o único chamador é o WhatsApp). A web, o admin
 * e a agenda chamam as RPCs do banco diretamente, sem este núcleo.
 *
 * Fluxo:
 * 1. Contexto do pedido (request_id, correlation_id, chave de idempotência)
 * 2. Guarda da agenda (bloqueios do Google + conferência ao vivo)
 * 3. RPC de reserva: book_appointment_whatsapp (origem WhatsApp) ou
 *    book_appointment_guest. A chave de idempotência é resolvida DENTRO da RPC,
 *    sob trava, em idempotency_keys (20261124001760); as notificações saem do
 *    trigger da reserva, na mesma transação.
 *
 * Saíram (sem chamador; correção 11): a consulta a idempotency_records
 * (check_idempotency), a reserva de cliente autenticado (book_appointment_admin)
 * e a gravação save_idempotency. A tabela e as RPCs continuam no banco.
 *
 * WhatsApp booking MUST use this core: WHATSAPP_BOOKING_USES_CORE_API=true
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { parseBookRpcResponse, type BookRpcOutcome } from "@/lib/booking-rpc-result";
import { assertSlotAvailable } from "@/lib/quest/booking-guard.server";
import { createRequestContext, setRequestContext } from "./correlation.server";
import { logEvent, metricCounter, METRICS } from "./observability.server";

// ─── Types ─────────────────────────────────────────────────────────────────

type BookingChannel = "web" | "pwa" | "android" | "ios" | "whatsapp" | "admin";

interface BookingRequest {
  shopId: string;
  professionalId: string;
  serviceId: string;
  startsAt: string;
  endsAt: string;
  source: BookingChannel;
  // For guest booking:
  guest?: { name: string; phone: string; email?: string };
  /**
   * Conversa de origem (agendamento pelo WhatsApp). Presente com `guest`, a
   * reserva usa book_appointment_whatsapp, que grava o marcador
   * WHATSAPP_BOOKING_CREATED na MESMA transação da reserva.
   */
  whatsappConversationId?: string;
  notes?: string;
  // Idempotency
  idempotencyKey?: string;
  // Correlation
  correlationId?: string;
  requestId?: string;
  // Expected version for offline conflict detection
  expectedVersion?: number;
  /** Sem sugestão de próximos horários em slot_taken (tentativa intermediária). */
  semSugestoes?: boolean;
  /** Cancela a guarda do Google e as RPCs quando o prazo de quem chama acaba. */
  signal?: AbortSignal;
}

/** Aplica o sinal de cancelamento à consulta, quando houver (supabase-js). */
function comSinal<T>(consulta: T, signal?: AbortSignal): T {
  if (!signal) return consulta;
  return (consulta as unknown as { abortSignal: (s: AbortSignal) => T }).abortSignal(signal);
}

export type BookingResult =
  | { ok: true; appointmentId: string; professionalId: string | null }
  | {
      ok: false;
      error:
        | "slot_taken"
        | "google_busy"
        | "blocked"
        | "stale_version"
        | "client_create_failed"
        | "book_failed"
        | "validation_error";
      rawError: string | null;
      nextAvailable?: string[];
      /** falha temporária (sem resposta da RPC), não recusa do pedido */
      temporario?: true;
    };

// ─── Core Booking ──────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** O valor se for uuid válido; senão null (colunas uuid recusariam o valor). */
export function comoUuid(valor: string | null | undefined): string | null {
  return valor && UUID.test(valor) ? valor : null;
}

/**
 * Reserva de convidado pela RPC transacional (hoje só o WhatsApp chama; o tipo
 * aceita web/PWA). A idempotência é INTEIRA da RPC: a chave é resolvida dentro
 * dela, sob trava, em idempotency_keys (20261124001760) — este núcleo não
 * confere repetição por conta própria.
 *
 * @param req pedido de reserva
 * @returns BookingResult com sucesso ou erro tipado
 */
export async function createBooking(req: BookingRequest): Promise<BookingResult> {
  // 1. Setup request context for correlation
  const ctx = createRequestContext({
    source: req.source,
    idempotencyKey: req.idempotencyKey ?? null,
    tenantId: req.shopId,
  });
  if (req.correlationId) ctx.correlationId = req.correlationId;
  if (req.requestId) ctx.requestId = req.requestId;
  setRequestContext(ctx);

  // Toda reserva de origem WhatsApp usa SEMPRE book_appointment_whatsapp
  // (escolhida pela origem): exige convidado e conversa. Sem eles, recusa já
  // aqui — antes da disponibilidade — e nunca cai na RPC comum (sem o
  // marcador de origem).
  const viaWhatsApp = req.source === "whatsapp";
  if (viaWhatsApp && (!req.guest || !req.whatsappConversationId?.trim())) {
    logEvent("booking_validation_error", {
      error: req.guest ? "whatsapp_conversation_required" : "whatsapp_guest_required",
      request_id: ctx.requestId,
      source: req.source,
    });
    return {
      ok: false,
      error: "validation_error",
      rawError: "whatsapp booking requires guest and whatsappConversationId",
    };
  }

  // Sem convidado não há identidade para reservar: recusa, antes da guarda.
  if (!req.guest) {
    logEvent("booking_validation_error", {
      error: "missing_identity",
      request_id: ctx.requestId,
      source: req.source,
    });
    return {
      ok: false,
      error: "validation_error",
      rawError: "booking requires a guest",
    };
  }

  // 2. Guarda da agenda (bloqueios do Google + conferência ao vivo)
  const slot = await assertSlotAvailable(req.professionalId, req.startsAt, req.endsAt, req.signal);
  if (!slot.available) {
    metricCounter(METRICS.DOUBLE_BOOKING_PREVENTED, 1);
    logEvent("booking_blocked_google_busy", {
      professional_id: req.professionalId,
      reason: slot.reason,
      request_id: ctx.requestId,
    });
    return {
      ok: false,
      // falha ao conferir não é "Google ocupado": é erro temporário
      error: slot.reason === "check_failed" ? "book_failed" : "google_busy",
      rawError: slot.reason,
    };
  }

  // 3. Parâmetros de book_appointment_guest (a do WhatsApp recebe todos)
  const paramsConvidado: Database["public"]["Functions"]["book_appointment_guest"]["Args"] = {
    _shop_id: req.shopId,
    _professional_id: req.professionalId,
    _service_id: req.serviceId,
    _starts_at: req.startsAt,
    _ends_at: req.endsAt,
    _guest_name: req.guest.name,
    _guest_phone: req.guest.phone,
    _guest_email: req.guest.email ?? undefined,
    _notes: req.notes ?? undefined,
    _idempotency_key: req.idempotencyKey ?? undefined,
  };

  // Reserva pelo WhatsApp: mesma RPC de convidado + marcador de origem na
  // mesma transação (migração 20261124001450). Ausente nos tipos gerados.
  // A resposta é declarada aqui: ReturnType de supabaseAdmin.rpc resolve todas
  // as rotinas de uma vez e passa do limite do TypeScript (TS2589).
  const { data: rpcData, error: rpcError } = viaWhatsApp
    ? await comSinal(
        (
          supabaseAdmin.rpc as unknown as (
            nome: string,
            args: Record<string, unknown>,
          ) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>
        )("book_appointment_whatsapp", {
          ...paramsConvidado,
          // a mesma forma canônica usada na chave e na checagem durável
          _conversation_id: req.whatsappConversationId?.trim(),
          // só uuid válido (o id pode vir de cabeçalho); senão vai nulo
          _correlation_id: comoUuid(ctx.correlationId),
          _request_id: comoUuid(ctx.requestId),
        }),
        req.signal,
      )
    : await comSinal(supabaseAdmin.rpc("book_appointment_guest", paramsConvidado), req.signal);
  const outcome: BookRpcOutcome = parseBookRpcResponse(rpcData, rpcError);

  if (!outcome.ok) {
    metricCounter(METRICS.DOUBLE_BOOKING_PREVENTED, 1);
    logEvent("booking_failed", {
      error: outcome.error,
      raw_error: outcome.rawError,
      request_id: ctx.requestId,
      source: req.source,
    });

    // Find next available slots for conflict
    let nextAvailable: string[] | undefined;
    if (outcome.error === "slot_taken" && !req.semSugestoes) {
      nextAvailable = await findNextAvailableSlots(
        req.professionalId,
        req.startsAt,
        req.endsAt,
        req.signal,
      );
    }

    return {
      ok: false,
      error: outcome.error,
      rawError: outcome.rawError,
      ...(outcome.temporario ? { temporario: true as const } : {}),
      ...(nextAvailable ? { nextAvailable } : {}),
    };
  }

  // Eventos: o trigger do banco (trg_appointment_event) já grava o evento e
  // as entradas de tempo real, Google e push na mesma transação do agendamento.
  // Emitir de novo aqui duplicava push e Google (e o índice único do outbox,
  // 20261124001420, agora recusa a segunda entrada).

  logEvent("booking_created", {
    appointment_id: outcome.appointmentId,
    source: req.source,
    request_id: ctx.requestId,
    correlation_id: ctx.correlationId,
  });

  return {
    ok: true,
    appointmentId: outcome.appointmentId,
    professionalId: outcome.professionalId,
  };
}

/**
 * Find the next 3 available 30-min slots after a conflict.
 */
async function findNextAvailableSlots(
  professionalId: string,
  startsAt: string,
  endsAt: string,
  signal?: AbortSignal,
): Promise<string[]> {
  try {
    const duration = new Date(endsAt).getTime() - new Date(startsAt).getTime();
    const slots: string[] = [];
    let cursor = new Date(startsAt);

    for (let i = 0; i < 6 && slots.length < 3; i++) {
      cursor = new Date(cursor.getTime() + duration);
      const slotEnd = new Date(cursor.getTime() + duration);
      if (signal?.aborted) break;
      const slotCheck = await assertSlotAvailable(
        professionalId,
        cursor.toISOString(),
        slotEnd.toISOString(),
        signal,
      );
      if (slotCheck.available) {
        slots.push(cursor.toISOString());
      }
    }

    return slots;
  } catch {
    return [];
  }
}
