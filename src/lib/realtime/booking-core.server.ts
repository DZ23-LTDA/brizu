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
import { emitEvent } from "./event-emitter.server";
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
    }
  | { ok: false; error: "idempotent_replay"; replay: { appointmentId: string } };

// ─── Core Booking ──────────────────────────────────────────────────────────

/**
 * Unified booking entry point. All channels call this.
 *
 * @param req Booking request from any channel
 * @returns BookingResult with success or typed error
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

  // 2. Check idempotency replay
  if (req.idempotencyKey) {
    const { data: idemData } = await supabaseAdmin.rpc("check_idempotency", {
      p_tenant_id: req.shopId,
      p_key: req.idempotencyKey,
      p_operation: "booking",
    });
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
  const slot = await assertSlotAvailable(req.professionalId, req.startsAt, req.endsAt);
  if (!slot.available) {
    metricCounter(METRICS.DOUBLE_BOOKING_PREVENTED, 1);
    logEvent("booking_blocked_google_busy", {
      professional_id: req.professionalId,
      reason: slot.reason,
      request_id: ctx.requestId,
    });
    return {
      ok: false,
      error: "google_busy",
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

  const { data: rpcData, error: rpcError } = await supabaseAdmin.rpc(rpcName, rpcParams);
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
    if (outcome.error === "slot_taken") {
      nextAvailable = await findNextAvailableSlots(req.professionalId, req.startsAt, req.endsAt);
    }

    return {
      ok: false,
      error: outcome.error,
      rawError: outcome.rawError,
      ...(nextAvailable ? { nextAvailable } : {}),
    };
  }

  // 5. Domain event emission (trigger also fires, but this adds outbox channels)
  await emitEvent({
    tenantId: req.shopId,
    aggregateType: "appointment",
    aggregateId: outcome.appointmentId,
    eventType: "APPOINTMENT_CREATED",
    source: req.source,
    ctx,
    channels: ["google_sync", "push"],
    payload: {
      appointment_id: outcome.appointmentId,
      shop_id: req.shopId,
      professional_id: req.professionalId,
      service_id: req.serviceId,
      starts_at: req.startsAt,
      ends_at: req.endsAt,
      client_id: req.clientId ?? null,
      guest: req.guest ?? null,
      version: 1,
    },
  });

  // 6. Save idempotency record
  if (req.idempotencyKey) {
    await supabaseAdmin.rpc("save_idempotency", {
      p_tenant_id: req.shopId,
      p_key: req.idempotencyKey,
      p_operation: "booking",
      p_request_hash: JSON.stringify(rpcParams).slice(0, 255),
      p_response: { appointment_id: outcome.appointmentId },
      p_status_code: 201,
    });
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
): Promise<string[]> {
  try {
    const duration = new Date(endsAt).getTime() - new Date(startsAt).getTime();
    const slots: string[] = [];
    let cursor = new Date(startsAt);

    for (let i = 0; i < 6 && slots.length < 3; i++) {
      cursor = new Date(cursor.getTime() + duration);
      const slotEnd = new Date(cursor.getTime() + duration);
      const slotCheck = await assertSlotAvailable(
        professionalId,
        cursor.toISOString(),
        slotEnd.toISOString(),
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
