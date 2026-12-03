// Sofia Concierge — Operational Alerts (PR-020).
//
// Pure evaluator: receives aggregated metrics + thresholds and returns a list
// of alerts. No external notification side-effects in this PR.
// Thresholds live in a single constant so they're tunable without code spread.

export type AlertSeverity = "info" | "warning" | "critical";

export type ConciergeAlert = {
  id: string;
  metric: string;
  severity: AlertSeverity;
  message: string;
  value: number;
  threshold: number;
  direction: "drop" | "spike";
};

export type ConciergeAlertThresholds = {
  // Drops (alert when value <= threshold)
  conversation_score_min: number;
  guidance_used_rate_min: number; // 0..100
  cache_hit_rate_min: number; // 0..100
  // Spikes (alert when value >= threshold)
  unknown_intent_rate_max: number; // 0..100
  handoff_rate_max: number; // 0..100
  tool_failed_rate_max: number; // 0..100
  slot_taken_rate_max: number; // 0..100
};

export const DEFAULT_ALERT_THRESHOLDS: ConciergeAlertThresholds = {
  conversation_score_min: 60,
  guidance_used_rate_min: 30,
  cache_hit_rate_min: 40,
  unknown_intent_rate_max: 20,
  handoff_rate_max: 15,
  tool_failed_rate_max: 10,
  slot_taken_rate_max: 10,
};

export type ConciergeAlertInputs = {
  conversation_score?: number | null;
  unknown_intent_rate?: number | null;
  handoff_rate?: number | null;
  tool_failed_rate?: number | null;
  guidance_used_rate?: number | null;
  cache_hit_rate?: number | null;
  slot_taken_rate?: number | null;
};

function pushDrop(
  out: ConciergeAlert[],
  id: string,
  metric: string,
  value: number | null | undefined,
  threshold: number,
  severity: AlertSeverity,
) {
  if (typeof value !== "number" || !Number.isFinite(value)) return;
  if (value <= threshold) {
    out.push({
      id,
      metric,
      severity,
      message: `${metric} caiu para ${value} (limiar ${threshold})`,
      value,
      threshold,
      direction: "drop",
    });
  }
}

function pushSpike(
  out: ConciergeAlert[],
  id: string,
  metric: string,
  value: number | null | undefined,
  threshold: number,
  severity: AlertSeverity,
) {
  if (typeof value !== "number" || !Number.isFinite(value)) return;
  if (value >= threshold) {
    out.push({
      id,
      metric,
      severity,
      message: `${metric} subiu para ${value} (limiar ${threshold})`,
      value,
      threshold,
      direction: "spike",
    });
  }
}

export function evaluateConciergeAlerts(
  inputs: ConciergeAlertInputs,
  thresholds: ConciergeAlertThresholds = DEFAULT_ALERT_THRESHOLDS,
): ConciergeAlert[] {
  const alerts: ConciergeAlert[] = [];
  pushDrop(
    alerts,
    "conversation_score_drop",
    "conversation_score",
    inputs.conversation_score,
    thresholds.conversation_score_min,
    "warning",
  );
  pushDrop(
    alerts,
    "guidance_used_drop",
    "guidance_used_rate",
    inputs.guidance_used_rate,
    thresholds.guidance_used_rate_min,
    "info",
  );
  pushDrop(
    alerts,
    "cache_hit_drop",
    "cache_hit_rate",
    inputs.cache_hit_rate,
    thresholds.cache_hit_rate_min,
    "info",
  );
  pushSpike(
    alerts,
    "unknown_intent_spike",
    "unknown_intent_rate",
    inputs.unknown_intent_rate,
    thresholds.unknown_intent_rate_max,
    "warning",
  );
  pushSpike(
    alerts,
    "handoff_spike",
    "handoff_rate",
    inputs.handoff_rate,
    thresholds.handoff_rate_max,
    "warning",
  );
  pushSpike(
    alerts,
    "tool_failed_spike",
    "tool_failed_rate",
    inputs.tool_failed_rate,
    thresholds.tool_failed_rate_max,
    "critical",
  );
  pushSpike(
    alerts,
    "slot_taken_spike",
    "slot_taken_rate",
    inputs.slot_taken_rate,
    thresholds.slot_taken_rate_max,
    "warning",
  );
  return alerts;
}
