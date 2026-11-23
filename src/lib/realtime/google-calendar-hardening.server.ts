/**
 * DZ23 Realtime Orchestration — Google Calendar Hardening
 *
 * Enhances the existing Google Calendar bidirectional sync with:
 * - sync_version tracking
 * - last_synced_at
 * - Loop prevention (formalized)
 * - Privacy: NEVER persist event.summary — use "Indisponível" / "Agenda pessoal"
 *
 * GOOGLE_SYNC_LOOP=false
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logEvent, metricCounter, METRICS } from "./observability.server";

// ─── Privacy Constants ─────────────────────────────────────────────────────

/**
 * Privacy: Google Calendar event summaries are NEVER persisted in DZ23.
 * When importing Google busy blocks, we use these generic labels instead.
 */
export const PRIVACY_LABELS = {
  BUSY: "Indisponível",
  PERSONAL: "Agenda pessoal",
} as const;

// ─── Loop Prevention ───────────────────────────────────────────────────────

/**
 * Check if a Google Calendar event was created by DZ23 (outbound sync).
 * If so, skip inbound sync for that event to prevent infinite loops.
 *
 * Loop prevention rules:
 * 1. Outbound: DZ23 → Google (creates/updates event with source=dz23)
 * 2. Inbound: Google → DZ23 (reconcile fetches events)
 * 3. If event.source === 'dz23', skip inbound (it's our own event coming back)
 * 4. If event was already synced (sync_version matches), skip
 */
export async function isOwnOutboundEvent(googleEventId: string): Promise<boolean> {
  // Check if this google_event_id belongs to an existing appointment
  // that was created by DZ23 (outbound sync)
  const { data: appt } = await supabaseAdmin
    .from("appointments")
    .select("id, source, sync_version")
    .eq("google_event_id", googleEventId)
    .not("status", "eq", "canceled")
    .limit(1);

  if (appt && appt.length > 0) {
    // This event is linked to a DZ23 appointment → it's our outbound event
    logEvent("google_sync_loop_prevented", {
      google_event_id: googleEventId,
      appointment_id: appt[0].id,
    });
    return true;
  }

  return false;
}

// ─── Sync Version Management ───────────────────────────────────────────────

/**
 * Increment sync_version on professional_calendar_tokens after a sync cycle.
 * Used to detect stale syncs and trigger re-sync when needed.
 */
export async function incrementSyncVersion(professionalId: string): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from("professional_calendar_tokens")
    .update({
      sync_version: supabaseAdmin.rpc("increment_sync_version").toString() as unknown as number,
      last_synced_at: new Date().toISOString(),
      sync_status: "synced",
    })
    .eq("professional_id", professionalId)
    .select("sync_version")
    .single();

  if (error) {
    // Fallback: manual increment
    const { data: current } = await supabaseAdmin
      .from("professional_calendar_tokens")
      .select("sync_version")
      .eq("professional_id", professionalId)
      .single();

    const newVersion = (current?.sync_version ?? 0) + 1;
    await supabaseAdmin
      .from("professional_calendar_tokens")
      .update({
        sync_version: newVersion,
        last_synced_at: new Date().toISOString(),
        sync_status: "synced",
      })
      .eq("professional_id", professionalId);

    return newVersion;
  }

  return data?.sync_version ?? 0;
}

/**
 * Get current sync version for a professional's calendar.
 */
export async function getSyncVersion(professionalId: string): Promise<number> {
  const { data } = await supabaseAdmin
    .from("professional_calendar_tokens")
    .select("sync_version, last_synced_at, sync_status")
    .eq("professional_id", professionalId)
    .single();

  return data?.sync_version ?? 0;
}

// ─── Privacy-Safe Busy Block Import ────────────────────────────────────────

/**
 * Import Google Calendar busy blocks with privacy-safe labels.
 * NEVER persists event.summary — uses PRIVACY_LABELS instead.
 *
 * This is the hardened version of the reconcile flow.
 * Called from the Google Calendar webhook handler.
 */
export async function importBusyBlocksHardened(
  professionalId: string,
  busyPeriods: Array<{ start: string; end: string; source: string }>,
): Promise<number> {
  let imported = 0;

  for (const period of busyPeriods) {
    // Use privacy label — NEVER the real event summary
    const privacyLabel =
      period.source === "google_calendar" ? PRIVACY_LABELS.BUSY : PRIVACY_LABELS.PERSONAL;

    const { error } = await supabaseAdmin.from("calendar_busy_blocks").upsert(
      {
        professional_id: professionalId,
        start_time: period.start,
        end_time: period.end,
        source: "google_sync",
        label: privacyLabel,
        sync_version: await getSyncVersion(professionalId),
      },
      { onConflict: "professional_id,start_time,end_time,source" },
    );

    if (!error) {
      imported++;
    }
  }

  // Emit GOOGLE_BUSY_IMPORTED event
  const { emitEvent } = await import("./event-emitter.server");
  // Get shop_id for the professional
  const { data: prof } = await supabaseAdmin
    .from("professionals")
    .select("shop_id")
    .eq("id", professionalId)
    .single();

  if (prof?.shop_id) {
    await emitEvent({
      tenantId: prof.shop_id,
      aggregateType: "professional_block",
      aggregateId: professionalId,
      eventType: "GOOGLE_BUSY_IMPORTED",
      source: "google_sync",
      payload: {
        professional_id: professionalId,
        imported_count: imported,
        sync_version: await getSyncVersion(professionalId),
      },
    });
  }

  logEvent("google_busy_imported_hardened", {
    professional_id: professionalId,
    imported_count: imported,
  });

  return imported;
}

// ─── Sync Status Helpers ───────────────────────────────────────────────────

/**
 * Mark a professional's calendar as needing sync (e.g., after token refresh).
 */
export async function markSyncNeeded(professionalId: string): Promise<void> {
  await supabaseAdmin
    .from("professional_calendar_tokens")
    .update({ sync_status: "syncing" })
    .eq("professional_id", professionalId);
}

/**
 * Mark sync error for a professional's calendar.
 */
export async function markSyncError(professionalId: string, error: string): Promise<void> {
  await supabaseAdmin
    .from("professional_calendar_tokens")
    .update({
      sync_status: "error",
      last_synced_at: new Date().toISOString(),
    })
    .eq("professional_id", professionalId);

  metricCounter(METRICS.GOOGLE_SYNC_FAILURES, 1);
  logEvent("google_sync_error_marked", {
    professional_id: professionalId,
    error,
  });
}

/**
 * Emit GOOGLE_SYNC_COMPLETED event after a successful sync cycle.
 */
export async function emitSyncCompleted(
  professionalId: string,
  shopId: string,
  syncVersion: number,
): Promise<void> {
  const { emitEvent } = await import("./event-emitter.server");
  await emitEvent({
    tenantId: shopId,
    aggregateType: "professional_calendar",
    aggregateId: professionalId,
    eventType: "GOOGLE_SYNC_COMPLETED",
    source: "google_sync",
    payload: {
      professional_id: professionalId,
      sync_version: syncVersion,
      completed_at: new Date().toISOString(),
    },
  });
}
