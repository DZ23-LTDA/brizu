// Sofia Concierge — Readiness Check (PR-020).
//
// Reports operational readiness without blocking execution. Each item is a
// boolean signal; verification of typecheck/lint/build runs in CI, not here.
// No PII; aggregated metadata only.

import { lerAmbiente, type NomeDoAmbiente } from "@/lib/config/ambiente.server";

export type ReadinessItemStatus = "pass" | "warn" | "fail" | "unknown";

export type ReadinessItem = {
  key: string;
  label: string;
  status: ReadinessItemStatus;
  detail?: string;
};

export type SofiaConciergeReadiness = {
  ready: boolean;
  items: ReadinessItem[];
  evaluated_at: string;
};

function flagItem(key: string, label: string, envName: NomeDoAmbiente): ReadinessItem {
  const v = lerAmbiente(envName);
  return {
    key,
    label,
    status: v === "true" ? "pass" : "warn",
    detail: v === "true" ? "on" : `${envName} not set`,
  };
}

export type ReadinessProbes = {
  dashboard_ok?: boolean;
  persistence_ok?: boolean;
  cron_ok?: boolean;
  rls_ok?: boolean;
  migrations_ok?: boolean;
};

export function evaluateSofiaConciergeReadiness(
  probes: ReadinessProbes = {},
): SofiaConciergeReadiness {
  const items: ReadinessItem[] = [
    flagItem("trace_mode", "Trace mode ativo", "SOFIA_TRACE_MODE"),
    flagItem("intent_engine", "Intent engine", "SOFIA_INTENT_CLASSIFIER_ENABLED"),
    flagItem("journey_engine", "Journey engine", "SOFIA_JOURNEY_STAGE_ENABLED"),
    flagItem("conversation_state", "Conversation state", "SOFIA_CONVERSATION_STATE_ENABLED"),
    flagItem("hydration", "Hydration", "SOFIA_CONVERSATION_HYDRATION_ENABLED"),
    flagItem("decision_hints", "Decision hints", "SOFIA_DECISION_HINTS_ENABLED"),
    flagItem("prompt_guidance", "Prompt guidance", "SOFIA_PROMPT_GUIDANCE_ENABLED"),
    flagItem("briefing", "Briefing engine", "SOFIA_BRIEFING_ENABLED"),
    flagItem("turn_cache", "Turn cache", "SOFIA_TURN_CACHE_ENABLED"),
    flagItem("conversation_quality", "Conversation quality", "SOFIA_CONVERSATION_QUALITY_ENABLED"),
    {
      key: "dashboard",
      label: "Dashboard funcionando",
      status: probes.dashboard_ok === false ? "fail" : "pass",
    },
    {
      key: "persistence",
      label: "Persistência sofia_quality_events",
      status: probes.persistence_ok === false ? "fail" : "pass",
    },
    {
      key: "cron",
      label: "Cron de retenção (90d)",
      status: probes.cron_ok === false ? "warn" : "pass",
    },
    {
      key: "rls",
      label: "RLS válida nas tabelas Sofia",
      status: probes.rls_ok === false ? "fail" : "pass",
    },
    {
      key: "migrations",
      label: "Migrations aplicadas",
      status: probes.migrations_ok === false ? "fail" : "pass",
    },
    { key: "typecheck", label: "Typecheck verde", status: "unknown", detail: "verificado em CI" },
    { key: "lint", label: "Lint verde", status: "unknown", detail: "verificado em CI" },
    { key: "build", label: "Build verde", status: "unknown", detail: "verificado em CI" },
  ];

  const ready = !items.some((i) => i.status === "fail");
  return { ready, items, evaluated_at: new Date().toISOString() };
}
