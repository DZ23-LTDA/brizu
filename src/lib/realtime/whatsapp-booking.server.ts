/**
 * DZ23 Realtime Orchestration — WhatsApp Booking Flow
 *
 * Implements real booking via WhatsApp through the Core Booking service.
 * WHATSAPP_BOOKING_USES_CORE_API=true
 *
 * Flow:
 * 1. Parse intent from WhatsApp message (service, professional, date, time, client)
 * 2. Check server-authoritative availability
 * 3. On confirm: call core booking RPC (same as web/admin)
 * 4. On conflict: do NOT fake success — offer next available slots
 * 5. Idempotency key per conversation/operation
 */

import { createBooking, type BookingResult } from "./booking-core.server";
import { assertSlotAvailable } from "@/lib/quest/booking-guard.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { createRequestContext, setRequestContext } from "./correlation.server";
import { emitEvent } from "./event-emitter.server";
import { logEvent, metricCounter, METRICS } from "./observability.server";
import { formatTimeLocal, formatDateTimeLocal } from "@/lib/datetime";

// ─── Types ─────────────────────────────────────────────────────────────────

export interface WhatsAppBookingIntent {
  shopId: string;
  serviceId: string;
  professionalId: string | "any"; // "any" means any available professional
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  guestName: string;
  guestPhone: string;
  guestEmail?: string;
  conversationId: string; // WhatsApp conversation ID for idempotency
}

export type WhatsAppBookingResult =
  | { ok: true; appointmentId: string; message: string }
  | {
      ok: false;
      error:
        | "slot_unavailable"
        | "no_professional_available"
        | "booking_conflict"
        | "validation_error"
        | "internal_error";
      message: string;
      nextSlots?: string[];
    };

// ─── Intent Parsing ─────────────────────────────────────────────────────────

/**
 * Parse a WhatsApp booking intent from a natural language message.
 * In production: this would use an AI/LLM to extract structured data.
 * For now: expects structured input from the WhatsApp connector.
 */
export function parseBookingIntent(input: WhatsAppBookingIntent): {
  valid: boolean;
  error?: string;
  startsAt?: string;
  endsAt?: string;
} {
  // Validate date/time
  const dateStr = `${input.date}T${input.time}:00`;
  const startsAt = new Date(dateStr);
  if (isNaN(startsAt.getTime())) {
    return { valid: false, error: "invalid_date_time" };
  }

  // Check if date is in the past
  if (startsAt.getTime() < Date.now()) {
    return { valid: false, error: "past_date_time" };
  }

  return { valid: true, startsAt: startsAt.toISOString() };
}

// ─── Core WhatsApp Booking ──────────────────────────────────────────────────

/**
 * Execute a WhatsApp booking through the Core Booking service.
 *
 * This is the authoritative entry point for WhatsApp-originated bookings.
 * It does NOT create a parallel booking — it uses the same RPC as web/admin.
 *
 * @param intent Parsed booking intent from WhatsApp
 * @param serviceDurationMinutes Duration of the service (from DB)
 * @returns WhatsAppBookingResult
 */
export async function executeWhatsAppBooking(
  intent: WhatsAppBookingIntent,
  serviceDurationMinutes: number,
): Promise<WhatsAppBookingResult> {
  // Setup correlation context
  const idempotencyKey = `wa-${intent.conversationId}-${intent.date}-${intent.time}`;
  const ctx = createRequestContext({
    source: "whatsapp",
    idempotencyKey,
    tenantId: intent.shopId,
  });
  setRequestContext(ctx);

  // Emit WHATSAPP_BOOKING_REQUESTED
  await emitEvent({
    tenantId: intent.shopId,
    aggregateType: "whatsapp_booking",
    aggregateId: intent.conversationId,
    eventType: "WHATSAPP_BOOKING_REQUESTED",
    source: "whatsapp",
    ctx,
    payload: {
      shop_id: intent.shopId,
      service_id: intent.serviceId,
      professional_id: intent.professionalId,
      date: intent.date,
      time: intent.time,
      conversation_id: intent.conversationId,
    },
  });

  // Parse and validate intent
  const parsed = parseBookingIntent(intent);
  if (!parsed.valid || !parsed.startsAt) {
    return {
      ok: false,
      error: "validation_error",
      message: `Data/horário inválido: ${parsed.error}`,
    };
  }

  const startsAt = parsed.startsAt;
  const endsAt = new Date(
    new Date(startsAt).getTime() + serviceDurationMinutes * 60_000,
  ).toISOString();

  // If "any" professional, find an available one
  let professionalId = intent.professionalId;
  if (professionalId === "any") {
    const foundProf = await findAvailableProfessional(
      intent.shopId,
      intent.serviceId,
      startsAt,
      endsAt,
    );
    if (!foundProf) {
      metricCounter(METRICS.WHATSAPP_BOOKING_CONFLICTS, 1);
      return {
        ok: false,
        error: "no_professional_available",
        message: "Nenhum profissional disponível neste horário. Tente outro horário.",
      };
    }
    professionalId = foundProf;
  }

  // Call Core Booking (same RPC as web/admin)
  const result: BookingResult = await createBooking({
    shopId: intent.shopId,
    professionalId,
    serviceId: intent.serviceId,
    startsAt,
    endsAt,
    source: "whatsapp",
    guest: {
      name: intent.guestName,
      phone: intent.guestPhone,
      email: intent.guestEmail,
    },
    idempotencyKey,
    correlationId: ctx.correlationId,
    requestId: ctx.requestId,
  });

  // Handle idempotent replay
  if (!result.ok && result.error === "idempotent_replay") {
    // se o histórico não foi gravado na primeira vez, a repetição repõe
    await registrarOrigemWhatsApp(result.replay.appointmentId, intent, ctx, {
      professionalId,
      startsAt,
      endsAt,
    });
    return {
      ok: true,
      appointmentId: result.replay.appointmentId,
      message: "Seu agendamento já foi confirmado anteriormente.",
    };
  }

  if (!result.ok) {
    metricCounter(METRICS.WHATSAPP_BOOKING_CONFLICTS, 1);

    // On conflict: do NOT fake success — offer next available slots
    if (result.error === "slot_taken" || result.error === "google_busy") {
      const nextSlots = result.nextAvailable ?? [];
      const slotsMessage =
        nextSlots.length > 0
          ? `Próximos horários disponíveis: ${nextSlots
              .slice(0, 3)
              .map((s) => formatTimeLocal(s))
              .join(", ")}`
          : "Não há horários disponíveis nas próximas 3 faixas.";

      return {
        ok: false,
        error: "booking_conflict",
        message: `Este horário não está mais disponível. ${slotsMessage}`,
        nextSlots: nextSlots,
      };
    }

    return {
      ok: false,
      error: "booking_conflict",
      message: `Não foi possível agendar: ${result.error}. Tente outro horário.`,
    };
  }

  // Sucesso. As notificações (tempo real, Google e push) já saíram pelo trigger
  // trg_appointment_event, na mesma transação da reserva. Aqui só o histórico
  // de que a reserva veio do WhatsApp (ver registrarOrigemWhatsApp).
  await registrarOrigemWhatsApp(result.appointmentId, intent, ctx, {
    professionalId,
    startsAt,
    endsAt,
  });
  metricCounter(METRICS.WHATSAPP_BOOKING_SUCCESSES, 1);
  logEvent("whatsapp_booking_created", {
    appointment_id: result.appointmentId,
    conversation_id: intent.conversationId,
    professional_id: professionalId,
    service_id: intent.serviceId,
    starts_at: startsAt,
    request_id: ctx.requestId,
  });

  return {
    ok: true,
    appointmentId: result.appointmentId,
    message: `Agendamento confirmado para ${formatDateTimeLocal(startsAt)}.`,
  };
}

// ─── Histórico da origem WhatsApp ─────────────────────────────────────────

/**
 * Grava em domain_events que a reserva veio do WhatsApp, uma vez por
 * agendamento. Direto na tabela, sem a RPC emit_domain_event: a RPC grava
 * sempre os três canais no outbox, e o trigger da reserva já gravou os dela
 * (antes saíam dois Google e dois push). domain_events não tem trigger nem
 * leitor que publique. Falha aqui não desfaz a reserva (já notificada): fica
 * no log e a próxima repetição do mesmo pedido pelo WhatsApp grava de novo.
 */
async function registrarOrigemWhatsApp(
  appointmentId: string,
  intent: WhatsAppBookingIntent,
  ctx: { correlationId: string; requestId: string },
  extra: { professionalId: string; startsAt: string; endsAt: string },
): Promise<void> {
  const { data: existe, error: erroLeitura } = await supabaseAdmin
    .from("domain_events")
    .select("id")
    .eq("aggregate_id", appointmentId)
    .eq("event_type", "WHATSAPP_BOOKING_CREATED")
    .limit(1);
  if (erroLeitura) {
    // sem saber se já existe, não grava às cegas; a próxima repetição tenta de novo
    logEvent("whatsapp_booking_history_failed", {
      appointment_id: appointmentId,
      error: erroLeitura.message,
    });
    return;
  }
  if ((existe ?? []).length > 0) return;
  const { error } = await supabaseAdmin.from("domain_events").insert({
    tenant_id: intent.shopId,
    aggregate_type: "appointment",
    aggregate_id: appointmentId,
    event_type: "WHATSAPP_BOOKING_CREATED",
    source: "whatsapp",
    correlation_id: ctx.correlationId,
    request_id: ctx.requestId,
    payload: {
      appointment_id: appointmentId,
      shop_id: intent.shopId,
      professional_id: extra.professionalId,
      service_id: intent.serviceId,
      starts_at: extra.startsAt,
      ends_at: extra.endsAt,
      conversation_id: intent.conversationId,
    },
  });
  // 23505: outra repetição simultânea já gravou (índice único da migração
  // 20261124001440) — o histórico está lá, nada a fazer
  if (error && (error as { code?: string }).code !== "23505") {
    logEvent("whatsapp_booking_history_failed", {
      appointment_id: appointmentId,
      error: error.message,
    });
  }
}

// ─── Helper: Find Available Professional ──────────────────────────────────

/**
 * Find any available professional for a given service and time slot.
 */
async function findAvailableProfessional(
  shopId: string,
  serviceId: string,
  startsAt: string,
  endsAt: string,
): Promise<string | null> {
  // Get professionals that offer this service
  const { data: professionals } = await supabaseAdmin
    .from("professional_services")
    .select("professional_id")
    .eq("service_id", serviceId);

  if (!professionals || professionals.length === 0) return null;

  // Check each professional's availability
  for (const p of professionals) {
    const slot = await assertSlotAvailable(p.professional_id, startsAt, endsAt);
    if (slot.available) {
      return p.professional_id;
    }
  }

  return null;
}
