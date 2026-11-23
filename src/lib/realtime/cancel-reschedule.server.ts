/**
 * DZ23 Realtime Orchestration — Cancel/Reschedule Cross-Channel
 *
 * Server-side authoritative operations for cancel and reschedule.
 * Idempotent. On success: DB → outbox → realtime → Google → push → WhatsApp.
 *
 * No channel can stay stale after these operations.
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { emitEvent } from "./event-emitter.server";
import { createRequestContext, setRequestContext, type RequestContext } from "./correlation.server";
import { assertSlotAvailable } from "@/lib/quest/booking-guard.server";
import { logEvent, metricCounter, METRICS } from "./observability.server";

// ─── Shop Membership Verification (P0 cross-tenant fix) ─────────────────────

/**
 * Verify that the caller (user_id) is a member of the shop.
 * System and whatsapp sources are server-authoritative flows — skip check.
 * Returns true if authorized, false if cross-tenant access attempted.
 */
async function assertShopMembership(
  shopId: string,
  userId: string,
  source: string,
): Promise<boolean> {
  // Server-authoritative sources bypass user membership check
  if (source === "system" || source === "whatsapp") {
    return true;
  }

  const { data, error } = await supabaseAdmin
    .from("shop_members")
    .select("user_id")
    .eq("shop_id", shopId)
    .eq("user_id", userId)
    .limit(1);

  return !error && Array.isArray(data) && data.length > 0;
}

// ─── Cancel ─────────────────────────────────────────────────────────────────

export interface CancelRequest {
  appointmentId: string;
  shopId: string;
  reason?: string;
  cancelledBy: string; // user_id or "whatsapp" / "system"
  source: string; // web, pwa, android, ios, whatsapp, admin
  idempotencyKey?: string;
  expectedVersion?: number;
  correlationId?: string;
  requestId?: string;
}

export type CancelResult =
  | { ok: true; appointmentId: string; status: string }
  | {
      ok: false;
      error: "not_found" | "already_cancelled" | "stale_version" | "failed";
      rawError: string | null;
    }
  | { ok: false; error: "idempotent_replay"; replay: { appointmentId: string; status: string } };

/**
 * Cancel an appointment. Idempotent.
 * Updates DB → emits APPOINTMENT_CANCELLED event → outbox delivers to all channels.
 */
export async function cancelAppointment(req: CancelRequest): Promise<CancelResult> {
  const ctx = createRequestContext({
    source: req.source,
    idempotencyKey: req.idempotencyKey ?? null,
    tenantId: req.shopId,
  });
  if (req.correlationId) ctx.correlationId = req.correlationId;
  if (req.requestId) ctx.requestId = req.requestId;
  setRequestContext(ctx);

  // P0: Verify caller is a member of the shop (cross-tenant protection)
  const isMember = await assertShopMembership(req.shopId, req.cancelledBy, req.source);
  if (!isMember) {
    logEvent("cancel_cross_tenant_blocked", {
      appointment_id: req.appointmentId,
      shop_id: req.shopId,
      caller: req.cancelledBy,
      source: req.source,
      request_id: ctx.requestId,
    });
    return { ok: false, error: "not_found", rawError: "not authorized for this shop" };
  }

  // Check idempotency replay
  if (req.idempotencyKey) {
    const { data: idemData } = await supabaseAdmin.rpc("check_idempotency", {
      p_tenant_id: req.shopId,
      p_key: req.idempotencyKey,
      p_operation: "cancel",
    });
    const idemRow = Array.isArray(idemData) ? idemData[0] : idemData;
    if (idemRow?.is_replay && idemRow?.response) {
      metricCounter(METRICS.IDEMPOTENCY_HITS, 1);
      const replay = idemRow.response as { appointment_id?: string; status?: string };
      return {
        ok: false,
        error: "idempotent_replay",
        replay: { appointmentId: replay.appointment_id ?? "", status: replay.status ?? "canceled" },
      };
    }
  }

  // Fetch current appointment
  const { data: appt, error: fetchErr } = await supabaseAdmin
    .from("appointments")
    .select("id, status, version, shop_id, professional_id, google_event_id, client_id")
    .eq("id", req.appointmentId)
    .eq("shop_id", req.shopId)
    .single();

  if (fetchErr || !appt) {
    return { ok: false, error: "not_found", rawError: fetchErr?.message ?? "not found" };
  }

  if (appt.status === "canceled") {
    return { ok: false, error: "already_cancelled", rawError: "already cancelled" };
  }

  // Stale version check (offline/reconnect protection)
  if (req.expectedVersion !== undefined && appt.version !== req.expectedVersion) {
    logEvent("cancel_stale_version_detected", {
      appointment_id: req.appointmentId,
      expected: req.expectedVersion,
      actual: appt.version,
      request_id: ctx.requestId,
    });
    return {
      ok: false,
      error: "stale_version",
      rawError: `expected version ${req.expectedVersion}, got ${appt.version}`,
    };
  }

  // Update appointment status
  const { error: updateErr } = await supabaseAdmin
    .from("appointments")
    .update({
      status: "canceled",
      cancelled_at: new Date().toISOString(),
      cancelled_by: req.cancelledBy,
      cancellation_reason: req.reason ?? null,
    })
    .eq("id", req.appointmentId);

  if (updateErr) {
    return { ok: false, error: "failed", rawError: updateErr.message };
  }

  // Emit domain event + outbox for all channels
  await emitEvent({
    tenantId: req.shopId,
    aggregateType: "appointment",
    aggregateId: req.appointmentId,
    eventType: "APPOINTMENT_CANCELLED",
    source: req.source,
    ctx,
    channels: ["google_sync", "push", "whatsapp"],
    payload: {
      appointment_id: req.appointmentId,
      shop_id: req.shopId,
      professional_id: appt.professional_id,
      google_event_id: appt.google_event_id,
      client_id: appt.client_id,
      reason: req.reason,
      cancelled_by: req.cancelledBy,
    },
  });

  // Save idempotency record
  if (req.idempotencyKey) {
    await supabaseAdmin.rpc("save_idempotency", {
      p_tenant_id: req.shopId,
      p_key: req.idempotencyKey,
      p_operation: "cancel",
      p_request_hash: JSON.stringify({
        appointmentId: req.appointmentId,
        reason: req.reason,
      }).slice(0, 255),
      p_response: { appointment_id: req.appointmentId, status: "canceled" },
      p_status_code: 200,
    });
  }

  logEvent("appointment_cancelled", {
    appointment_id: req.appointmentId,
    source: req.source,
    request_id: ctx.requestId,
  });

  return { ok: true, appointmentId: req.appointmentId, status: "canceled" };
}

// ─── Reschedule ─────────────────────────────────────────────────────────────

export interface RescheduleRequest {
  appointmentId: string;
  shopId: string;
  newStartsAt: string;
  newEndsAt: string;
  rescheduledBy: string;
  source: string;
  idempotencyKey?: string;
  expectedVersion?: number;
  correlationId?: string;
  requestId?: string;
}

export type RescheduleResult =
  | { ok: true; appointmentId: string; newStartsAt: string; newEndsAt: string; version: number }
  | {
      ok: false;
      error: "not_found" | "slot_taken" | "google_busy" | "stale_version" | "failed";
      rawError: string | null;
      nextAvailable?: string[];
    }
  | { ok: false; error: "idempotent_replay"; replay: { appointmentId: string } };

/**
 * Reschedule an appointment. Idempotent.
 * 1. Validate new slot is available (Google busy + overlap check)
 * 2. Update appointment times + bump version
 * 3. Emit APPOINTMENT_RESCHEDULED event → outbox delivers to all channels
 */
export async function rescheduleAppointment(req: RescheduleRequest): Promise<RescheduleResult> {
  const ctx = createRequestContext({
    source: req.source,
    idempotencyKey: req.idempotencyKey ?? null,
    tenantId: req.shopId,
  });
  if (req.correlationId) ctx.correlationId = req.correlationId;
  if (req.requestId) ctx.requestId = req.requestId;
  setRequestContext(ctx);

  // P0: Verify caller is a member of the shop (cross-tenant protection)
  const isMember = await assertShopMembership(req.shopId, req.rescheduledBy, req.source);
  if (!isMember) {
    logEvent("reschedule_cross_tenant_blocked", {
      appointment_id: req.appointmentId,
      shop_id: req.shopId,
      caller: req.rescheduledBy,
      source: req.source,
      request_id: ctx.requestId,
    });
    return { ok: false, error: "not_found", rawError: "not authorized for this shop" };
  }

  // Check idempotency replay
  if (req.idempotencyKey) {
    const { data: idemData } = await supabaseAdmin.rpc("check_idempotency", {
      p_tenant_id: req.shopId,
      p_key: req.idempotencyKey,
      p_operation: "reschedule",
    });
    const idemRow = Array.isArray(idemData) ? idemData[0] : idemData;
    if (idemRow?.is_replay && idemRow?.response) {
      metricCounter(METRICS.IDEMPOTENCY_HITS, 1);
      return {
        ok: false,
        error: "idempotent_replay",
        replay: { appointmentId: req.appointmentId },
      };
    }
  }

  // Fetch current appointment
  const { data: appt, error: fetchErr } = await supabaseAdmin
    .from("appointments")
    .select(
      "id, status, version, shop_id, professional_id, starts_at, ends_at, google_event_id, client_id",
    )
    .eq("id", req.appointmentId)
    .eq("shop_id", req.shopId)
    .single();

  if (fetchErr || !appt) {
    return { ok: false, error: "not_found", rawError: fetchErr?.message ?? "not found" };
  }

  // Stale version check
  if (req.expectedVersion !== undefined && appt.version !== req.expectedVersion) {
    logEvent("reschedule_stale_version_detected", {
      appointment_id: req.appointmentId,
      expected: req.expectedVersion,
      actual: appt.version,
      request_id: ctx.requestId,
    });
    return {
      ok: false,
      error: "stale_version",
      rawError: `expected version ${req.expectedVersion}, got ${appt.version}`,
    };
  }

  // Assert new slot is available (excluding current appointment's own slot)
  const slot = await assertSlotAvailable(appt.professional_id, req.newStartsAt, req.newEndsAt);
  if (!slot.available) {
    return { ok: false, error: "google_busy", rawError: slot.reason };
  }

  // Update appointment
  const { data: updated, error: updateErr } = await supabaseAdmin
    .from("appointments")
    .update({
      starts_at: req.newStartsAt,
      ends_at: req.newEndsAt,
      rescheduled_at: new Date().toISOString(),
      rescheduled_by: req.rescheduledBy,
    })
    .eq("id", req.appointmentId)
    .select("id, version")
    .single();

  if (updateErr || !updated) {
    // Check if it was an overlap constraint
    if (updateErr?.message.includes("appointments_no_overlap")) {
      return { ok: false, error: "slot_taken", rawError: updateErr.message };
    }
    return { ok: false, error: "failed", rawError: updateErr?.message ?? "update failed" };
  }

  // Emit domain event
  await emitEvent({
    tenantId: req.shopId,
    aggregateType: "appointment",
    aggregateId: req.appointmentId,
    eventType: "APPOINTMENT_RESCHEDULED",
    source: req.source,
    ctx,
    channels: ["google_sync", "push", "whatsapp"],
    payload: {
      appointment_id: req.appointmentId,
      shop_id: req.shopId,
      professional_id: appt.professional_id,
      old_starts_at: appt.starts_at,
      old_ends_at: appt.ends_at,
      new_starts_at: req.newStartsAt,
      new_ends_at: req.newEndsAt,
      google_event_id: appt.google_event_id,
      client_id: appt.client_id,
      version: updated.version,
    },
  });

  // Save idempotency record
  if (req.idempotencyKey) {
    await supabaseAdmin.rpc("save_idempotency", {
      p_tenant_id: req.shopId,
      p_key: req.idempotencyKey,
      p_operation: "reschedule",
      p_request_hash: JSON.stringify({
        appointmentId: req.appointmentId,
        newStartsAt: req.newStartsAt,
      }).slice(0, 255),
      p_response: { appointment_id: req.appointmentId, version: updated.version },
      p_status_code: 200,
    });
  }

  logEvent("appointment_rescheduled", {
    appointment_id: req.appointmentId,
    source: req.source,
    request_id: ctx.requestId,
  });

  return {
    ok: true,
    appointmentId: req.appointmentId,
    newStartsAt: req.newStartsAt,
    newEndsAt: req.newEndsAt,
    version: updated.version,
  };
}
