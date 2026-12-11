// Sofia Concierge — Health Check (PR-020).
//
// Aggregates the state of each cognitive module into a single health snapshot.
// Pure function over feature-flag/env state and (optionally) measured metrics.
// No PII; never reads user content.

import { evaluateConciergeAlerts, type ConciergeAlert } from "./sofia-concierge-alerts.server";
import { lerAmbiente, type NomeDoAmbiente } from "@/lib/config/ambiente.server";

export type HealthStatus = "HEALTHY" | "WARNING" | "CRITICAL";

export type ConciergeModuleKey =
  | "intent_engine"
  | "journey_engine"
  | "conversation_state"
  | "hydration"
  | "decision_hints"
  | "prompt_guidance"
  | "briefing"
  | "turn_cache"
  | "conversation_quality"
  | "dashboard"
  | "persistence"
  | "retention";

export type ConciergeModuleState = {
  key: ConciergeModuleKey;
  enabled: boolean;
  status: HealthStatus;
  note?: string;
};

export type SofiaConciergeHealth = {
  status: HealthStatus;
  score: number; // 0..100
  modules: ConciergeModuleState[];
  alerts: ConciergeAlert[];
  evaluated_at: string;
};

function flagOn(name: NomeDoAmbiente): boolean {
  return lerAmbiente(name) === "true";
}

function moduleState(
  key: ConciergeModuleKey,
  enabled: boolean,
  note?: string,
): ConciergeModuleState {
  return {
    key,
    enabled,
    status: enabled ? "HEALTHY" : "WARNING",
    note,
  };
}

export type HealthEvaluationInput = {
  metrics?: Parameters<typeof evaluateConciergeAlerts>[0];
};

export function evaluateSofiaConciergeHealth(
  input: HealthEvaluationInput = {},
): SofiaConciergeHealth {
  const modules: ConciergeModuleState[] = [
    moduleState("intent_engine", flagOn("SOFIA_INTENT_CLASSIFIER_ENABLED")),
    moduleState("journey_engine", flagOn("SOFIA_JOURNEY_STAGE_ENABLED")),
    moduleState("conversation_state", flagOn("SOFIA_CONVERSATION_STATE_ENABLED")),
    moduleState("hydration", flagOn("SOFIA_CONVERSATION_HYDRATION_ENABLED")),
    moduleState("decision_hints", flagOn("SOFIA_DECISION_HINTS_ENABLED")),
    moduleState("prompt_guidance", flagOn("SOFIA_PROMPT_GUIDANCE_ENABLED")),
    moduleState("briefing", flagOn("SOFIA_BRIEFING_ENABLED")),
    moduleState("turn_cache", flagOn("SOFIA_TURN_CACHE_ENABLED")),
    moduleState("conversation_quality", flagOn("SOFIA_CONVERSATION_QUALITY_ENABLED")),
    // Dashboard / persistence / retention are always available once tables exist.
    moduleState("dashboard", true, "exposed via /platform/sofia-qualidade"),
    moduleState("persistence", true, "sofia_quality_events"),
    moduleState("retention", true, "cleanup_sofia_quality_events daily"),
  ];

  const alerts = evaluateConciergeAlerts(input.metrics ?? {});
  const critical = alerts.some((a) => a.severity === "critical");
  const warning = alerts.some((a) => a.severity === "warning");

  const enabledCount = modules.filter((m) => m.enabled).length;
  const baseScore = Math.round((enabledCount / modules.length) * 100);
  const penalty = critical ? 30 : warning ? 15 : 0;
  const score = Math.max(0, Math.min(100, baseScore - penalty));

  const status: HealthStatus = critical
    ? "CRITICAL"
    : warning || enabledCount < modules.length - 2
      ? "WARNING"
      : "HEALTHY";

  return {
    status,
    score,
    modules,
    alerts,
    evaluated_at: new Date().toISOString(),
  };
}
