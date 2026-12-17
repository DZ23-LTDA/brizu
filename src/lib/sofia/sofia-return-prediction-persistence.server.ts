// Sofia Relationship Engine — Return Prediction Persistence (PR-034).
//
// Best-effort insert of return prediction snapshots into
// `public.sofia_return_predictions`. Each call inserts a NEW row — predictions
// remain as historical records (no UPDATE).
//
// SAFETY CONTRACT (do not weaken without security review):
//  - NEVER persists PII (phone, name, email, message, prompt, token, secret,
//    customer free-text). Only ids, dates, enums, scores, booleans.
//  - NEVER throws. Never blocks the Sofia response.
//  - Writes use `supabaseAdmin` (service role); RLS restricts SELECT to
//    owners/staff/super_admin and forbids client writes.
//  - Gated by SOFIA_RETURN_PREDICTION_PERSISTENCE_ENABLED (default OFF).

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type {
  SofiaReturnPrediction,
  ReturnUrgency,
  ReturnRecurrencePattern,
  ReturnRecommendation,
} from "@/lib/sofia/sofia-return-predictor.server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isUuid(v: string | null | undefined): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

const URGENCIES: ReadonlySet<ReturnUrgency> = new Set<ReturnUrgency>([
  "none",
  "low",
  "medium",
  "high",
  "critical",
]);

const PATTERNS: ReadonlySet<ReturnRecurrencePattern> = new Set<ReturnRecurrencePattern>([
  "frequent",
  "regular",
  "occasional",
  "sporadic",
  "unknown",
]);

const RECOMMENDATIONS: ReadonlySet<ReturnRecommendation> = new Set<ReturnRecommendation>([
  "no_action",
  "monitor",
  "gentle_nudge",
  "reengage",
  "recover",
  "critical_recovery",
]);

function safeShortString(v: unknown, max = 64): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > max) return null;
  return s;
}

function safeIsoDate(v: string | null | undefined): string | null {
  if (typeof v !== "string") return null;
  return ISO_DATE_RE.test(v) ? v : null;
}

/** Persist confidence as 0..100 to match DB CHECK; engine emits 0..1. */
function toPercent(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const pct = v <= 1 ? v * 100 : v;
  return Math.max(0, Math.min(100, Math.round(pct * 100) / 100));
}

export interface PersistReturnPredictionInput {
  shopId: string;
  customerId: string;
  prediction: SofiaReturnPrediction;
  source?: string;
  tracer?: SofiaTracer;
}

export interface PersistReturnPredictionResult {
  persisted: boolean;
  reason?: string;
}

export function isReturnPredictionPersistenceEnabled(): boolean {
  return lerAmbiente("SOFIA_RETURN_PREDICTION_PERSISTENCE_ENABLED") === "true";
}

export async function persistReturnPrediction(
  input: PersistReturnPredictionInput,
): Promise<PersistReturnPredictionResult> {
  const tracer = input.tracer;
  const source = safeShortString(input.source ?? "relationship_engine") ?? "relationship_engine";
  const t0 = Date.now();

  tracer?.emit("return_prediction_persistence_started", {
    shop_id: input.shopId,
    source,
    confidence: input.prediction?.prediction_confidence ?? null,
    urgency: input.prediction?.urgency ?? null,
  });

  if (!isReturnPredictionPersistenceEnabled()) {
    return { persisted: false, reason: "flag_off" };
  }
  if (!isUuid(input.shopId) || !isUuid(input.customerId)) {
    tracer?.emit("return_prediction_persistence_failed", {
      shop_id: input.shopId,
      source,
      reason: "invalid_scope",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, reason: "invalid_scope" };
  }

  const pred = input.prediction;
  const predictedDate = safeIsoDate(pred?.predicted_return_date);
  if (!predictedDate) {
    // No actual prediction; nothing to persist as a historical snapshot.
    return { persisted: false, reason: "no_prediction" };
  }

  const urgency = pred.urgency && URGENCIES.has(pred.urgency) ? pred.urgency : null;
  const pattern =
    pred.recurrence_pattern && PATTERNS.has(pred.recurrence_pattern)
      ? pred.recurrence_pattern
      : null;
  const recommendation =
    pred.recommendation && RECOMMENDATIONS.has(pred.recommendation) ? pred.recommendation : null;

  const row = {
    shop_id: input.shopId,
    customer_id: input.customerId,
    predicted_return_date: predictedDate,
    return_window_start: safeIsoDate(pred.return_window_start),
    return_window_end: safeIsoDate(pred.return_window_end),
    prediction_confidence: toPercent(pred.prediction_confidence),
    recurrence_pattern: pattern,
    urgency,
    overdue: typeof pred.overdue === "boolean" ? pred.overdue : null,
    recommendation,
    source,
  };

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("sofia_return_predictions").insert(row);
    const duration = Date.now() - t0;
    if (error) {
      tracer?.emit("return_prediction_persistence_failed", {
        shop_id: input.shopId,
        source,
        reason: error.code ?? "db_error",
        duration_ms: duration,
      });
      return { persisted: false, reason: error.code ?? "db_error" };
    }
    tracer?.emit("return_prediction_persistence_finished", {
      shop_id: input.shopId,
      source,
      inserted: 1,
      confidence: row.prediction_confidence,
      urgency: row.urgency,
      duration_ms: duration,
    });
    return { persisted: true };
  } catch (err) {
    tracer?.emit("return_prediction_persistence_failed", {
      shop_id: input.shopId,
      source,
      reason: err instanceof Error ? err.name : "exception",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, reason: "exception" };
  }
}
