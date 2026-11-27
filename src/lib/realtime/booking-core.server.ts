/**
 * DZ23 Realtime Orchestration — Unified Booking Core
 *
 * Single entry point for ALL booking channels: web, PWA, Android, iOS,
 * WhatsApp, admin/reception. All use the SAME transacional RPC + booking guard.
 *
 * Flow:
 * 1. Create request context (request_id, correlation_id, idempotency_key)
 * 2. Check idempotency replay
 * 3. Assert slot available (Google busy blocks + live check)
 * 4. Call booking RPC (book_appointment_guest / book_appointment_admin / book_appointment_safe)
 * 5. Emit domain event + outbox entries (same transaction as trigger)
 * 6. Save idempotency record
 *
 * WhatsApp booking MUST use this core: WHATSAPP_BOOKING_USES_CORE_API=true
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { parseBookRpcResponse, type BookRpcOutcome } from "@/lib/booking-rpc-result";
import { assertSlotAvailable } from "@/lib/quest/booking-guard.server";
import { createRequestContext, setRequestContext, type RequestContext } from "./correlation.server";
import { logEvent, logError, metricCounter, METRICS } from "./observability.server";
import { EVENT_SOURCE } from "./event-types";

// ─── Types ─────────────────────────────────────────────────────────────────

export type BookingChannel = "web" | "pwa" | "android" | "ios" | "whatsapp" | "admin";

export interface BookingRequest {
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
  // For authenticated booking:
  clientId?: string;
  price?: number;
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
    }
  | { ok: false; error: "idempotent_replay"; replay: { appointmentId: string } };

// ─── Core Booking ──────────────────────────────────────────────────────────

/**
 * Esta chave idempotente já criou uma reserva? Devolve o id do agendamento ou
 * null. Só leitura (check_idempotency não grava nada). Serve para quem precisa
 * reconhecer a repetição ANTES de passos que dependem do horário livre — numa
 * repetição o horário já está ocupado pela própria reserva. Erro de leitura
 * devolve "erro" (nunca null): tratar como pedido novo poderia recusar por
 * horário ocupado uma reserva que já existe — quem chama pede nova tentativa.
 */
export async function repeticaoDaReserva(
  shopId: string,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<string | null | "erro"> {
  const { data, error } = await comSinal(
    supabaseAdmin.rpc("check_idempotency", {
      p_tenant_id: shopId,
      p_key: idempotencyKey,
      p_operation: "booking",
    }),
    signal,
  );
  if (error) {
    logEvent("booking_replay_check_failed", { key: idempotencyKey, error: error.message });
    return "erro";
  }
  const linha = Array.isArray(data) ? data[0] : data;
  if (!linha?.is_replay) return null;
  // repetição registrada sem resposta (pedido simultâneo ainda em voo): não é
  // pedido novo — quem chama pede nova tentativa
  if (!linha.response) return "erro";
  const id = (linha.response as { appointment_id?: string }).appointment_id;
  // repetição sem o id da reserva: registro inconsistente; não é "pedido novo"
  if (!id) {
    logEvent("booking_replay_without_id", { key: idempotencyKey });
    return "erro";
  }
  return id;
}

/**
 * Unified booking entry point. All channels call this.
 *
 * @param req Booking request from any channel
 * @returns BookingResult with success or typed error
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** O valor se for uuid válido; senão null (colunas uuid recusariam o valor). */
export function comoUuid(valor: string | null | undefined): string | null {
  return valor && UUID.test(valor) ? valor : null;
}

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
  // aqui — antes da checagem de repetição e da disponibilidade — e nunca cai
  // na RPC comum ou na de cliente autenticado (sem o marcador de origem).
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

  // 2. Check idempotency replay
  if (req.idempotencyKey) {
    const { data: idemData, error: erroIdem } = await comSinal(
      supabaseAdmin.rpc("check_idempotency", {
        p_tenant_id: req.shopId,
        p_key: req.idempotencyKey,
        p_operation: "booking",
      }),
      req.signal,
    );
    // Sem conseguir conferir a repetição, não reserva (falha temporária): um
    // retry do mesmo pedido poderia virar segunda reserva em outro horário.
    if (erroIdem) {
      logEvent("booking_idempotency_check_failed", {
        key: req.idempotencyKey,
        error: erroIdem.message,
        request_id: ctx.requestId,
      });
      return { ok: false, error: "book_failed", rawError: "idempotency_check_failed" };
    }
    const idemRow = Array.isArray(idemData) ? idemData[0] : idemData;
    if (idemRow?.is_replay && idemRow?.response) {
      metricCounter(METRICS.IDEMPOTENCY_HITS, 1);
      logEvent("booking_idempotent_replay", {
        key: req.idempotencyKey,
        request_id: ctx.requestId,
      });
      const replay = idemRow.response as { appointment_id?: string };
      return {
        ok: false,
        error: "idempotent_replay",
        replay: { appointmentId: replay.appointment_id ?? "" },
      };
    }
  }

  // 3. Assert slot available (Google busy blocks + live check)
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

  // 4. Call appropriate booking RPC based on channel
  type BookingRpcName = "book_appointment_guest" | "book_appointment_admin";
  type BookingRpcArgs =
    | Database["public"]["Functions"]["book_appointment_guest"]["Args"]
    | Database["public"]["Functions"]["book_appointment_admin"]["Args"];
  let rpcName: BookingRpcName;
  let rpcParams: BookingRpcArgs;

  if (req.guest) {
    // Guest booking (web public, WhatsApp, PWA without login)
    rpcName = "book_appointment_guest";
    rpcParams = {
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
  } else if (req.clientId) {
    // Authenticated booking (admin, app)
    rpcName = "book_appointment_admin";
    rpcParams = {
      _shop_id: req.shopId,
      _professional_id: req.professionalId,
      _service_id: req.serviceId,
      _client_id: req.clientId,
      _starts_at: req.startsAt,
      _ends_at: req.endsAt,
      _price: req.price ?? 0,
      _notes: req.notes ?? undefined,
    };
  } else {
    // book_appointment_safe requires _client_id; without guest or clientId
    // there is no bookable identity - fail closed with a validation error.
    logEvent("booking_validation_error", {
      error: "missing_identity",
      request_id: ctx.requestId,
      source: req.source,
    });
    return {
      ok: false,
      error: "validation_error",
      rawError: "booking requires either guest or clientId",
    };
  }

  // Reserva pelo WhatsApp: mesma RPC de convidado + marcador de origem na
  // mesma transação (migração 20261124001450). Ausente nos tipos gerados.
  const { data: rpcData, error: rpcError } = viaWhatsApp
    ? await comSinal(
        (
          supabaseAdmin.rpc as unknown as (
            nome: string,
            args: Record<string, unknown>,
          ) => ReturnType<typeof supabaseAdmin.rpc>
        )("book_appointment_whatsapp", {
          ...rpcParams,
          // a mesma forma canônica usada na chave e na checagem durável
          _conversation_id: req.whatsappConversationId?.trim(),
          // só uuid válido (o id pode vir de cabeçalho); senão vai nulo
          _correlation_id: comoUuid(ctx.correlationId),
          _request_id: comoUuid(ctx.requestId),
        }),
        req.signal,
      )
    : await comSinal(supabaseAdmin.rpc(rpcName, rpcParams), req.signal);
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

  // 5. Eventos: o trigger do banco (trg_appointment_event) já grava o evento e
  // as entradas de tempo real, Google e push na mesma transação do agendamento.
  // Emitir de novo aqui duplicava push e Google (e o índice único do outbox,
  // 20261124001420, agora recusa a segunda entrada).

  // 6. Save idempotency record — só para book_appointment_admin, que não grava
  // a chave. book_appointment_guest (e a whatsapp, que a envolve) já grava a
  // chave na MESMA transação da reserva (advisory lock + idempotency_keys,
  // provado em scripts/provas/prova-chave*.sql): gravar de novo era redundante
  // e prendia o pedido depois da reserva, fora do prazo de quem chama.
  if (req.idempotencyKey && rpcName === "book_appointment_admin") {
    // A reserva já está gravada; falhar aqui não a desfaz. Retry do mesmo pedido
    // continua sem duplicar: mesmo horário/profissional cai em appointments_no_overlap
    // e, no WhatsApp, a checagem durável acha o marcador de origem (D6).
    const { error: erroSalvar } = await comSinal(
      supabaseAdmin.rpc("save_idempotency", {
        p_tenant_id: req.shopId,
        p_key: req.idempotencyKey,
        p_operation: "booking",
        p_request_hash: JSON.stringify(rpcParams).slice(0, 255),
        p_response: { appointment_id: outcome.appointmentId },
        p_status_code: 201,
      }),
      AbortSignal.timeout(10_000),
    );
    if (erroSalvar) {
      logEvent("booking_idempotency_save_failed", {
        key: req.idempotencyKey,
        appointment_id: outcome.appointmentId,
        error: erroSalvar.message,
        request_id: ctx.requestId,
      });
    }
  }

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
