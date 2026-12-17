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
  /** Sem flag: aparece ligado no painel, mas fica fora da contagem da nota. */
  sempreAtivo?: true;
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

const SEMPRE_ATIVO = "sem flag: sempre ativo em /api/sofia/chat";

/**
 * Módulos que rodam sem flag em /api/sofia/chat. Fonte única: o painel de
 * prontidão e os testes conferem contra esta lista.
 */
export const MODULOS_SEMPRE_ATIVOS = [
  "intent_engine",
  "journey_engine",
  "conversation_state",
  "hydration",
  "conversation_quality",
] as const satisfies readonly ConciergeModuleKey[];

function moduloSempreAtivo(key: ConciergeModuleKey): ConciergeModuleState {
  return { ...moduleState(key, true, SEMPRE_ATIVO), sempreAtivo: true };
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
    // Sem flag: rodam em todo /api/sofia/chat (antes o painel lia flags que
    // nenhuma funcionalidade usava e os mostrava desligados).
    moduloSempreAtivo("intent_engine"),
    moduloSempreAtivo("journey_engine"),
    moduloSempreAtivo("conversation_state"),
    moduloSempreAtivo("hydration"),
    moduleState("decision_hints", flagOn("SOFIA_DECISION_HINTS_ENABLED")),
    moduleState("prompt_guidance", flagOn("SOFIA_PROMPT_GUIDANCE_ENABLED")),
    moduleState("briefing", flagOn("SOFIA_BRIEFING_ENABLED")),
    // a mesma flag que o cache de verdade lê (sofia-turn-cache.server.ts)
    moduleState("turn_cache", flagOn("SOFIA_TURN_CACHE")),
    moduloSempreAtivo("conversation_quality"),
    // Dashboard / persistence / retention are always available once tables exist.
    moduleState("dashboard", true, "exposed via /platform/sofia-qualidade"),
    moduleState("persistence", true, "sofia_quality_events"),
    moduleState("retention", true, "cleanup_sofia_quality_events daily"),
  ];

  const alerts = evaluateConciergeAlerts(input.metrics ?? {});
  const critical = alerts.some((a) => a.severity === "critical");
  const warning = alerts.some((a) => a.severity === "warning");

  // A nota não conta os módulos sempre ativos (sem flag): eles aparecem na lista,
  // mas ficam fora do numerador E do denominador. Contam as 4 flags e dashboard,
  // persistência e retenção (fixos em ligado; por isso o piso é 3/7). Com as 4
  // flags ligadas, a nota é 100 e o estado é HEALTHY.
  const contados = modules.filter((m) => !m.sempreAtivo);
  const enabledCount = contados.filter((m) => m.enabled).length;
  const baseScore = contados.length ? Math.round((enabledCount / contados.length) * 100) : 100;
  const penalty = critical ? 30 : warning ? 15 : 0;
  const score = Math.max(0, Math.min(100, baseScore - penalty));

  const status: HealthStatus = critical
    ? "CRITICAL"
    : warning || enabledCount < contados.length - 2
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
