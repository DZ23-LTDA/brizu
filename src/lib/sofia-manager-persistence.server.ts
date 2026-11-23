// Sofia Manager — Snapshot Persistence (PR-042).
//
// Append-only persistence of consolidated SofiaManagerSnapshot rows into
// `public.sofia_manager_snapshots`. Strict safety contract:
//
//   - NEVER persists PII (phone, name, email, message, prompt, token, secret).
//   - NEVER throws. Never blocks the manager response.
//   - Writes use `supabaseAdmin` (service role). RLS restricts SELECT to
//     shop members and super_admin; clients cannot insert/update.
//   - Gated by SOFIA_MANAGER_SNAPSHOT_PERSISTENCE_ENABLED (default OFF).
//   - Append-only: no updates, no upserts. Each call inserts at most one row.

import type { SofiaManagerSnapshot } from "@/lib/sofia-manager-core.server";
import type { SofiaTracer } from "@/lib/sofia-trace.server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUSES: ReadonlySet<string> = new Set([
  "excellent",
  "healthy",
  "attention",
  "warning",
  "critical",
]);

function isUuid(v: string | null | undefined): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

function clampScore(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}

function nullableScore(v: number | null | undefined): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  return clampScore(v);
}

function nullableCount(v: number | null | undefined): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  return Math.max(0, Math.floor(v));
}

function safeVersion(v: string | null | undefined): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > 32) return null;
  return s;
}

export interface PersistManagerSnapshotInput {
  shopId: string;
  snapshot: SofiaManagerSnapshot;
  tracer?: SofiaTracer;
}

export interface PersistManagerSnapshotResult {
  persisted: boolean;
  inserted: number;
  reason?: string;
}

export function isManagerSnapshotPersistenceEnabled(): boolean {
  return process.env.SOFIA_MANAGER_SNAPSHOT_PERSISTENCE_ENABLED === "true";
}

export async function persistManagerSnapshot(
  input: PersistManagerSnapshotInput,
): Promise<PersistManagerSnapshotResult> {
  const tracer = input.tracer;
  const t0 = Date.now();
  const score = clampScore(input.snapshot.overall_score);
  const status = STATUSES.has(input.snapshot.overall_status) ? input.snapshot.overall_status : null;

  tracer?.emit("manager_snapshot_persistence_started", {
    shop_id: input.shopId,
    score,
    status,
  });

  if (!isManagerSnapshotPersistenceEnabled()) {
    return { persisted: false, inserted: 0, reason: "flag_off" };
  }
  if (!isUuid(input.shopId)) {
    tracer?.emit("manager_snapshot_persistence_failed", {
      shop_id: input.shopId,
      reason: "invalid_scope",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, inserted: 0, reason: "invalid_scope" };
  }
  if (!status) {
    tracer?.emit("manager_snapshot_persistence_failed", {
      shop_id: input.shopId,
      reason: "invalid_status",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, inserted: 0, reason: "invalid_status" };
  }

  const s = input.snapshot;
  const row = {
    shop_id: input.shopId,
    overall_score: score,
    overall_status: status,
    relationship_score: nullableScore(s.relationship_health?.score),
    sales_score: nullableScore(s.sales_health?.score),
    concierge_score: nullableScore(s.concierge_health?.score),
    ai_score: nullableScore(s.ai_health?.score),
    booking_score: nullableScore(s.booking_health?.score),
    conversation_score: nullableScore(s.conversation_health?.score),
    cache_score: nullableScore(s.cache_health?.score),
    alerts_count: nullableCount(s.alerts_count),
    pending_reviews: nullableCount(s.pending_reviews),
    recommendations_pending: nullableCount(s.recommendations_pending),
    manager_version: safeVersion(s.manager_version),
    generated_at: s.generated_at ?? null,
  };

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("sofia_manager_snapshots").insert(row as never);

    const duration = Date.now() - t0;
    if (error) {
      tracer?.emit("manager_snapshot_persistence_failed", {
        shop_id: input.shopId,
        score,
        status,
        reason: error.code ?? "db_error",
        duration_ms: duration,
      });
      return { persisted: false, inserted: 0, reason: error.code ?? "db_error" };
    }

    tracer?.emit("manager_snapshot_persistence_finished", {
      shop_id: input.shopId,
      score,
      status,
      inserted: 1,
      duration_ms: duration,
    });
    return { persisted: true, inserted: 1 };
  } catch (err) {
    tracer?.emit("manager_snapshot_persistence_failed", {
      shop_id: input.shopId,
      score,
      status,
      reason: err instanceof Error ? err.name : "exception",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, inserted: 0, reason: "exception" };
  }
}
