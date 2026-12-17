// Sofia Manager — Trend Analyzer (PR-043).
//
// Pure analytics module. Detects directional trends, volatility, status
// transitions and per-module degradation/improvement from a window of
// persisted `sofia_manager_snapshots` rows.
//
// Safety contract:
//  - Read-only. No I/O, no automation, no message dispatch.
//  - Returns only aggregates and enums. Never PII.

import type { ManagerSnapshotRow } from "@/lib/sofia/sofia-manager-timeseries.server";
import type { SofiaManagerStatus } from "@/lib/sofia/sofia-manager-core.server";

/* -------------------------------------------------------------------------- */
/* Public types                                                               */
/* -------------------------------------------------------------------------- */

export type ManagerTrendDirection = "improving" | "stable" | "degrading" | "volatile" | "unknown";

export type ManagerStatusTransitionKind = "positive" | "neutral" | "negative" | "critical";

export interface ManagerStatusTransition {
  from: SofiaManagerStatus | "unknown";
  to: SofiaManagerStatus | "unknown";
  kind: ManagerStatusTransitionKind;
  occurred: boolean;
}

export interface ManagerModuleDelta {
  module: string;
  current_avg: number;
  previous_avg: number;
  delta: number;
}

export interface SofiaManagerTrendAnalysis {
  shop_id: string | null;
  window_days: number;
  current_score: number;
  previous_score: number;
  score_delta: number;
  trend_direction: ManagerTrendDirection;
  trend_strength: number; // 0..100 — magnitude of |delta| / volatility composite
  status_transition: ManagerStatusTransition;
  degraded_modules: ManagerModuleDelta[];
  improved_modules: ManagerModuleDelta[];
  critical_modules: ManagerModuleDelta[];
  alerts: number;
  recommendation: string;
  generated_at: string;
}

/* -------------------------------------------------------------------------- */
/* Thresholds (centralized)                                                   */
/* -------------------------------------------------------------------------- */

const SOFIA_MANAGER_TREND_THRESHOLDS = {
  IMPROVING_DELTA: 5,
  DEGRADING_DELTA: -5,
  VOLATILE_STDDEV: 8,
  CRITICAL_SCORE: 40,
  WARNING_SCORE: 60,
  MODULE_CRITICAL_SCORE: 40,
  MODULE_DELTA_RELEVANT: 5,
} as const;

const MODULE_FIELDS: ReadonlyArray<{ module: string; field: keyof ManagerSnapshotRow }> = [
  { module: "relationship", field: "relationship_score" },
  { module: "sales", field: "sales_score" },
  { module: "concierge", field: "concierge_score" },
  { module: "ai", field: "ai_score" },
  { module: "booking", field: "booking_score" },
  { module: "conversation", field: "conversation_score" },
  { module: "cache", field: "cache_score" },
];

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function mean(nums: number[]): number {
  if (nums.length === 0) return 0;
  return nums.reduce((acc, v) => acc + v, 0) / nums.length;
}

function stddev(nums: number[]): number {
  if (nums.length < 2) return 0;
  const m = mean(nums);
  const v = nums.reduce((acc, x) => acc + (x - m) ** 2, 0) / nums.length;
  return Math.sqrt(v);
}

function moduleAvg(rows: ManagerSnapshotRow[], key: keyof ManagerSnapshotRow): number {
  const vals = rows
    .map((r) => r[key])
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return vals.length === 0 ? 0 : mean(vals);
}

function scoreToStatus(score: number): SofiaManagerStatus | "unknown" {
  if (!Number.isFinite(score) || score <= 0) return "unknown";
  if (score >= 90) return "excellent";
  if (score >= 75) return "healthy";
  if (score >= 60) return "attention";
  if (score >= 40) return "warning";
  return "critical";
}

function classifyTransition(
  from: SofiaManagerStatus | "unknown",
  to: SofiaManagerStatus | "unknown",
): ManagerStatusTransitionKind {
  if (to === "critical") return "critical";
  if (from === to) return "neutral";
  const rank: Record<string, number> = {
    unknown: -1,
    critical: 0,
    warning: 1,
    attention: 2,
    healthy: 3,
    excellent: 4,
  };
  const dr = (rank[to] ?? -1) - (rank[from] ?? -1);
  if (dr > 0) return "positive";
  if (dr < 0) return "negative";
  return "neutral";
}

function classifyDirection(delta: number, sd: number): ManagerTrendDirection {
  const t = SOFIA_MANAGER_TREND_THRESHOLDS;
  if (sd >= t.VOLATILE_STDDEV && Math.abs(delta) < t.IMPROVING_DELTA) return "volatile";
  if (delta >= t.IMPROVING_DELTA) return "improving";
  if (delta <= t.DEGRADING_DELTA) return "degrading";
  return "stable";
}

function recommend(
  direction: ManagerTrendDirection,
  transition: ManagerStatusTransitionKind,
  criticalCount: number,
): string {
  if (criticalCount > 0) return "Investigar módulos críticos imediatamente.";
  if (transition === "critical")
    return "Transição para estado crítico — acionar revisão gerencial.";
  if (direction === "degrading") return "Tendência de degradação — revisar módulos em queda.";
  if (direction === "volatile") return "Operação volátil — estabilizar antes de novas mudanças.";
  if (direction === "improving") return "Tendência positiva — manter operação atual.";
  if (direction === "stable") return "Operação estável — nenhuma ação requerida.";
  return "Dados insuficientes — coletar mais snapshots.";
}

/* -------------------------------------------------------------------------- */
/* Public entry                                                               */
/* -------------------------------------------------------------------------- */

export interface BuildManagerTrendInput {
  rows: ManagerSnapshotRow[];
  windowDays: number;
  shopId?: string | null;
}

export function buildManagerTrendAnalysis(
  input: BuildManagerTrendInput,
): SofiaManagerTrendAnalysis {
  const { rows, windowDays } = input;
  const shopId = input.shopId ?? null;
  const safe = rows.filter((r) => typeof r.overall_score === "number");
  const now = new Date().toISOString();

  if (safe.length < 2) {
    return {
      shop_id: shopId,
      window_days: windowDays,
      current_score: 0,
      previous_score: 0,
      score_delta: 0,
      trend_direction: "unknown",
      trend_strength: 0,
      status_transition: {
        from: "unknown",
        to: "unknown",
        kind: "neutral",
        occurred: false,
      },
      degraded_modules: [],
      improved_modules: [],
      critical_modules: [],
      alerts: 0,
      recommendation: recommend("unknown", "neutral", 0),
      generated_at: now,
    };
  }

  const half = Math.floor(safe.length / 2);
  const earlier = safe.slice(0, Math.max(1, half));
  const later = safe.slice(half);

  const earlierScores = earlier.map((r) => r.overall_score as number);
  const laterScores = later.map((r) => r.overall_score as number);
  const previous = round1(mean(earlierScores));
  const current = round1(mean(laterScores));
  const delta = round1(current - previous);
  const sd = round1(stddev(safe.map((r) => r.overall_score as number)));

  const direction = classifyDirection(delta, sd);
  const fromStatus = scoreToStatus(previous);
  const toStatus = scoreToStatus(current);
  const transitionKind = classifyTransition(fromStatus, toStatus);
  const transition: ManagerStatusTransition = {
    from: fromStatus,
    to: toStatus,
    kind: transitionKind,
    occurred: fromStatus !== toStatus,
  };

  const moduleDeltas: ManagerModuleDelta[] = MODULE_FIELDS.map(({ module, field }) => {
    const previousAvg = round1(moduleAvg(earlier, field));
    const currentAvg = round1(moduleAvg(later, field));
    return {
      module,
      current_avg: currentAvg,
      previous_avg: previousAvg,
      delta: round1(currentAvg - previousAvg),
    };
  });

  const relevant = SOFIA_MANAGER_TREND_THRESHOLDS.MODULE_DELTA_RELEVANT;
  const degraded_modules = moduleDeltas.filter((m) => m.delta <= -relevant);
  const improved_modules = moduleDeltas.filter((m) => m.delta >= relevant);
  const critical_modules = moduleDeltas.filter(
    (m) =>
      m.current_avg > 0 && m.current_avg < SOFIA_MANAGER_TREND_THRESHOLDS.MODULE_CRITICAL_SCORE,
  );

  const alerts = safe.reduce(
    (acc, r) => acc + (typeof r.alerts_count === "number" ? r.alerts_count : 0),
    0,
  );

  // Strength: |delta| normalized to 0..100 with volatility penalty.
  const magnitude = Math.min(100, Math.abs(delta) * 10);
  const volatilityPenalty = Math.min(50, sd * 2);
  const strength = Math.max(0, Math.round(magnitude - volatilityPenalty / 2));

  return {
    shop_id: shopId,
    window_days: windowDays,
    current_score: current,
    previous_score: previous,
    score_delta: delta,
    trend_direction: direction,
    trend_strength: strength,
    status_transition: transition,
    degraded_modules,
    improved_modules,
    critical_modules,
    alerts,
    recommendation: recommend(direction, transitionKind, critical_modules.length),
    generated_at: now,
  };
}
