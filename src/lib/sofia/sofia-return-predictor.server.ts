// Sofia Relationship Engine — Return Predictor (PR-033).
//
// Estimates when a customer is likely to return to the shop, derived purely
// from data ALREADY loaded by the cognitive pipeline (customer profile +
// history points + relationship health). No new queries. Read-only,
// advisory, never sends WhatsApp, never creates campaigns, never alters
// Sofia behavior, prompts, or tools.
//
// SAFETY CONTRACT (do not weaken without security review):
//  - Pure derivation. Inputs must come from the request pipeline.
//  - Never logs/traces PII: phone, email, name, messages, prompts, tokens,
//    secrets. Traces only opaque aggregates.
//  - Output is advisory copy only — no prices, promos, names, or promises.

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import type {
  CustomerHistoryPoint,
  SofiaCustomerProfile,
} from "@/lib/sofia/sofia-customer-profile.server";
import type { RelationshipHealth } from "@/lib/sofia/sofia-relationship-engine.server";

export type ReturnUrgency = "none" | "low" | "medium" | "high" | "critical";

export type ReturnRecurrencePattern =
  | "frequent" // <= 21d
  | "regular" // 22..45d
  | "occasional" // 46..90d
  | "sporadic" // > 90d
  | "unknown";

export type ReturnRecommendation =
  | "no_action" // not enough signal
  | "monitor" // on schedule
  | "gentle_nudge" // approaching window
  | "reengage" // overdue, low/medium
  | "recover" // overdue, high
  | "critical_recovery"; // overdue, critical

export interface SofiaReturnPrediction {
  version: "v1";
  /** Best-effort ISO date (YYYY-MM-DD) for the expected return; null when no signal. */
  predicted_return_date: string | null;
  /** Days from "now" to predicted_return_date; negative when overdue; null when unknown. */
  days_until_return: number | null;
  /** 0..1 confidence in the prediction. */
  prediction_confidence: number;
  recurrence_pattern: ReturnRecurrencePattern;
  /** ISO date for the start of the suggested return window; null when unknown. */
  return_window_start: string | null;
  /** ISO date for the end of the suggested return window; null when unknown. */
  return_window_end: string | null;
  overdue: boolean;
  urgency: ReturnUrgency;
  recommendation: ReturnRecommendation;
  /** Generic advisory copy — never PII, never promises. */
  advisory_text: string;
  calculated_at: string;
}

export interface ComputeReturnPredictionInput {
  profile?: SofiaCustomerProfile | null;
  history?: ReadonlyArray<CustomerHistoryPoint>;
  health?: RelationshipHealth | null;
  tracer?: SofiaTracer;
  /** Opaque scope for trace tagging — never PII. */
  scope?: { shop_id?: string | null; thread_id?: string | null } | null;
}

const DAY_MS = 86_400_000;
const MIN_CONFIDENCE_FOR_PREDICTION = 0.25;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}

function toIsoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function lastVisitMs(history: ReadonlyArray<CustomerHistoryPoint>): number | null {
  let best: number | null = null;
  for (const h of history) {
    if (!h.starts_at) continue;
    const t = Date.parse(h.starts_at);
    if (!Number.isFinite(t)) continue;
    if (best === null || t > best) best = t;
  }
  return best;
}

function recurrencePattern(avgDays: number | null): ReturnRecurrencePattern {
  if (avgDays === null || avgDays <= 0 || !Number.isFinite(avgDays)) return "unknown";
  if (avgDays <= 21) return "frequent";
  if (avgDays <= 45) return "regular";
  if (avgDays <= 90) return "occasional";
  return "sporadic";
}

function urgencyFor(daysUntil: number | null, pattern: ReturnRecurrencePattern): ReturnUrgency {
  if (daysUntil === null) return "none";
  if (daysUntil > 7) return "none";
  if (daysUntil > 0) return "low";
  // overdue (≤ 0)
  const overdueDays = -daysUntil;
  if (pattern === "frequent") {
    if (overdueDays >= 21) return "critical";
    if (overdueDays >= 10) return "high";
    if (overdueDays >= 3) return "medium";
    return "low";
  }
  if (pattern === "regular") {
    if (overdueDays >= 45) return "critical";
    if (overdueDays >= 20) return "high";
    if (overdueDays >= 7) return "medium";
    return "low";
  }
  if (pattern === "occasional") {
    if (overdueDays >= 90) return "critical";
    if (overdueDays >= 45) return "high";
    if (overdueDays >= 14) return "medium";
    return "low";
  }
  // sporadic / unknown
  if (overdueDays >= 180) return "critical";
  if (overdueDays >= 90) return "high";
  if (overdueDays >= 30) return "medium";
  return "low";
}

function recommendationFor(
  urgency: ReturnUrgency,
  overdue: boolean,
  health: RelationshipHealth | null | undefined,
  confidence: number,
): ReturnRecommendation {
  if (confidence < MIN_CONFIDENCE_FOR_PREDICTION) return "no_action";
  if (!overdue) {
    if (urgency === "low") return "gentle_nudge";
    return "monitor";
  }
  if (urgency === "critical" || health?.recovery_priority === "critical")
    return "critical_recovery";
  if (urgency === "high") return "recover";
  if (urgency === "medium" || urgency === "low") return "reengage";
  return "monitor";
}

const ADVISORY_BY_RECOMMENDATION: Record<ReturnRecommendation, string> = {
  no_action: "",
  monitor: "Cliente dentro do intervalo habitual; apenas acompanhar, sem ação ativa.",
  gentle_nudge:
    "Próximo da janela de retorno habitual; se houver contexto natural, comentar com leveza.",
  reengage:
    "Intervalo acima do habitual deste perfil; acolher primeiro, depois sugerir retorno sem pressão.",
  recover: "Cliente em atraso significativo; priorizar tom acolhedor antes de qualquer sugestão.",
  critical_recovery:
    "Relacionamento em risco crítico; considerar revisão humana antes de qualquer ação ativa.",
};

/**
 * Compute a return prediction from already-loaded pipeline data.
 * Pure function — emits at most one trace event, never writes to storage.
 */
export function computeReturnPrediction(
  input: ComputeReturnPredictionInput,
): SofiaReturnPrediction {
  const history = input.history ?? [];
  const avgDays = input.profile?.average_days_between_visits ?? null;
  const pattern = recurrencePattern(avgDays);
  const lastMs = lastVisitMs(history);
  const now = Date.now();
  const calculatedAt = new Date(now).toISOString();

  // Base confidence: history length + presence of avg + health confidence.
  const historySize = history.length;
  const healthConfidence = clamp(Number(input.health?.confidence ?? 0), 0, 1);
  const baseConfidence = clamp(
    Math.min(1, historySize / 6) * 0.6 + (avgDays ? 0.25 : 0) + healthConfidence * 0.15,
    0,
    1,
  );

  // Without avg days OR last visit, we cannot predict.
  if (avgDays === null || avgDays <= 0 || lastMs === null) {
    const out: SofiaReturnPrediction = {
      version: "v1",
      predicted_return_date: null,
      days_until_return: null,
      prediction_confidence: Number(baseConfidence.toFixed(2)),
      recurrence_pattern: pattern,
      return_window_start: null,
      return_window_end: null,
      overdue: false,
      urgency: "none",
      recommendation: "no_action",
      advisory_text: ADVISORY_BY_RECOMMENDATION.no_action,
      calculated_at: calculatedAt,
    };
    input.tracer?.emit("return_prediction_generated", {
      shop_id: input.scope?.shop_id ?? null,
      thread_id: input.scope?.thread_id ?? null,
      confidence: out.prediction_confidence,
      urgency: out.urgency,
      overdue: out.overdue,
      recurrence_pattern: out.recurrence_pattern,
      has_prediction: false,
    });
    return out;
  }

  const predictedMs = lastMs + avgDays * DAY_MS;
  // Window = avg ± 25% with sane bounds.
  const windowSpan = Math.max(2, Math.round(avgDays * 0.25));
  const windowStartMs = predictedMs - windowSpan * DAY_MS;
  const windowEndMs = predictedMs + windowSpan * DAY_MS;

  const daysUntil = Math.round((predictedMs - now) / DAY_MS);
  const overdue = daysUntil <= 0;
  const urgency = urgencyFor(daysUntil, pattern);
  const recommendation = recommendationFor(urgency, overdue, input.health ?? null, baseConfidence);

  const out: SofiaReturnPrediction = {
    version: "v1",
    predicted_return_date: toIsoDate(predictedMs),
    days_until_return: daysUntil,
    prediction_confidence: Number(baseConfidence.toFixed(2)),
    recurrence_pattern: pattern,
    return_window_start: toIsoDate(windowStartMs),
    return_window_end: toIsoDate(windowEndMs),
    overdue,
    urgency,
    recommendation,
    advisory_text: ADVISORY_BY_RECOMMENDATION[recommendation],
    calculated_at: calculatedAt,
  };

  input.tracer?.emit("return_prediction_generated", {
    shop_id: input.scope?.shop_id ?? null,
    thread_id: input.scope?.thread_id ?? null,
    confidence: out.prediction_confidence,
    urgency: out.urgency,
    overdue: out.overdue,
    recurrence_pattern: out.recurrence_pattern,
    days_until_return: out.days_until_return,
    has_prediction: true,
    prediction_window: {
      start: out.return_window_start,
      end: out.return_window_end,
    },
  });

  return out;
}
