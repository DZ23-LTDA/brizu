// Sofia Concierge — Readiness Check (PR-020).
//
// Reports operational readiness without blocking execution. Each item is a
// boolean signal; verification of typecheck/lint/build runs in CI, not here.
// No PII; aggregated metadata only.

import { lerAmbiente, type NomeDoAmbiente } from "@/lib/config/ambiente.server";
import type { MODULOS_SEMPRE_ATIVOS } from "@/lib/sofia/sofia-concierge-health.server";

export type ReadinessItemStatus = "pass" | "warn" | "fail" | "unknown";

export type ReadinessItem = {
  key: string;
  label: string;
  status: ReadinessItemStatus;
  detail?: string;
  /** Sem flag: roda sempre em /api/sofia/chat (lista em MODULOS_SEMPRE_ATIVOS). */
  sempreAtivo?: true;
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

// o tipo da chave vem da lista única: módulo fora dela não compila aqui
function sempreAtivo(key: (typeof MODULOS_SEMPRE_ATIVOS)[number], label: string): ReadinessItem {
  return { key, label, status: "pass", detail: "sem flag: sempre ativo", sempreAtivo: true };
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
    // Sem flag: rodam em todo /api/sofia/chat.
    sempreAtivo("intent_engine", "Intent engine"),
    sempreAtivo("journey_engine", "Journey engine"),
    sempreAtivo("conversation_state", "Conversation state"),
    sempreAtivo("hydration", "Hydration"),
    flagItem("decision_hints", "Decision hints", "SOFIA_DECISION_HINTS_ENABLED"),
    flagItem("prompt_guidance", "Prompt guidance", "SOFIA_PROMPT_GUIDANCE_ENABLED"),
    flagItem("briefing", "Briefing engine", "SOFIA_BRIEFING_ENABLED"),
    // a mesma flag que o cache de verdade lê (sofia-turn-cache.server.ts)
    flagItem("turn_cache", "Turn cache", "SOFIA_TURN_CACHE"),
    sempreAtivo("conversation_quality", "Conversation quality"),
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
