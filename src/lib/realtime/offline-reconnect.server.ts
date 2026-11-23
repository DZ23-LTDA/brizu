/**
 * DZ23 Realtime Orchestration — Offline/Reconnect Version Protection
 *
 * Server wins. When a client reconnects after being offline:
 * - Validates version (optimistic concurrency control)
 * - Detects conflict
 * - Does NOT silently overwrite newer changes
 * - Returns typed error: STALE_VERSION / CONFLICT
 *
 * Every mutation that supports offline must pass expectedVersion.
 * The server compares against current DB version and rejects if stale.
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logEvent } from "./observability.server";

// ─── Types ─────────────────────────────────────────────────────────────────

export type VersionCheckResult =
  | { ok: true; currentVersion: number }
  | { ok: false; error: "STALE_VERSION"; expected: number; actual: number }
  | { ok: false; error: "CONFLICT"; message: string }
  | { ok: false; error: "NOT_FOUND"; message: string };

// ─── Version Validation ────────────────────────────────────────────────────

/**
 * Validate that the client's expected version matches the current DB version.
 * Call this before any mutation that supports offline/reconnect.
 *
 * @param appointmentId The appointment being mutated
 * @param expectedVersion The version the client thinks is current
 * @param shopId The shop ID for tenant isolation (P1 fix — prevents cross-tenant version probing)
 * @returns VersionCheckResult
 */
export async function validateVersion(
  appointmentId: string,
  expectedVersion: number,
  shopId?: string,
): Promise<VersionCheckResult> {
  let query = supabaseAdmin
    .from("appointments")
    .select("id, version, status, updated_at, shop_id")
    .eq("id", appointmentId);

  // P1: Filter by shop_id to prevent cross-tenant version probing
  if (shopId) {
    query = query.eq("shop_id", shopId);
  }

  const { data: appt, error } = await query.single();

  if (error || !appt) {
    return {
      ok: false,
      error: "NOT_FOUND",
      message: `Appointment ${appointmentId} not found`,
    };
  }

  if (appt.version !== expectedVersion) {
    logEvent("stale_version_detected", {
      appointment_id: appointmentId,
      expected: expectedVersion,
      actual: appt.version,
      updated_at: appt.updated_at,
    });
    return {
      ok: false,
      error: "STALE_VERSION",
      expected: expectedVersion,
      actual: appt.version,
    };
  }

  return { ok: true, currentVersion: appt.version };
}

/**
 * Typed conflict response for offline/reconnect scenarios.
 * Used by cancel/reschedule operations when version mismatch detected.
 */
export function conflictResponse(
  expected: number,
  actual: number,
): {
  ok: false;
  error: "STALE_VERSION";
  detail: string;
  expected_version: number;
  actual_version: number;
} {
  return {
    ok: false,
    error: "STALE_VERSION",
    detail: `Version conflict: expected ${expected}, got ${actual}. Please refresh and try again.`,
    expected_version: expected,
    actual_version: actual,
  };
}

/**
 * Get the current version of an appointment (for client-side optimistic locking).
 * @param shopId Optional shop ID for tenant isolation
 */
export async function getCurrentVersion(
  appointmentId: string,
  shopId?: string,
): Promise<number | null> {
  let query = supabaseAdmin.from("appointments").select("version").eq("id", appointmentId);

  if (shopId) {
    query = query.eq("shop_id", shopId);
  }

  const { data } = await query.single();

  return data?.version ?? null;
}

/**
 * Batch check versions for multiple appointments (e.g., calendar sync).
 * @param shopId Optional shop ID for tenant isolation
 */
export async function batchValidateVersions(
  checks: Array<{ appointmentId: string; expectedVersion: number }>,
  shopId?: string,
): Promise<Array<{ appointmentId: string; result: VersionCheckResult }>> {
  const ids = checks.map((c) => c.appointmentId);

  let query = supabaseAdmin.from("appointments").select("id, version").in("id", ids);

  if (shopId) {
    query = query.eq("shop_id", shopId);
  }

  const { data: appts } = await query;

  const versionMap = new Map<string, number>(
    (appts ?? []).map((a: { id: string; version: number }) => [a.id, a.version]),
  );

  return checks.map((check) => {
    const actual = versionMap.get(check.appointmentId);
    if (actual === undefined) {
      return {
        appointmentId: check.appointmentId,
        result: { ok: false, error: "NOT_FOUND", message: "not found" } as VersionCheckResult,
      };
    }
    if (actual !== check.expectedVersion) {
      return {
        appointmentId: check.appointmentId,
        result: {
          ok: false,
          error: "STALE_VERSION",
          expected: check.expectedVersion,
          actual,
        } as VersionCheckResult,
      };
    }
    return {
      appointmentId: check.appointmentId,
      result: { ok: true, currentVersion: actual } as VersionCheckResult,
    };
  });
}
