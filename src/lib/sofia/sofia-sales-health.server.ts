// Sofia Sales Engine — Health Snapshot (PR-028).
//
// Pure-function aggregation of the Sales Engine state. No PII, never reads
// customer content. Safe to call from server functions and dashboards.

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerAmbiente, type NomeDoAmbiente } from "@/lib/config/ambiente.server";

export const SOFIA_SALES_ENGINE_VERSION = "phase-3.PR-028";

export type SalesHealthStatus = "HEALTHY" | "WARNING" | "CRITICAL";

export type SalesHealthModuleKey =
  | "engine_enabled"
  | "persistence"
  | "conversion_tracking"
  | "lifecycle"
  | "dashboard"
  | "traces"
  | "cron"
  | "readiness";

export interface SalesHealthModule {
  key: SalesHealthModuleKey;
  enabled: boolean;
  status: SalesHealthStatus;
  note?: string;
}

export interface SofiaSalesEngineHealth {
  status: SalesHealthStatus;
  score: number; // 0..100
  version: string;
  modules: SalesHealthModule[];
  evaluated_at: string;
}

function flagOn(name: NomeDoAmbiente): boolean {
  return lerAmbiente(name) === "true";
}

function mod(
  key: SalesHealthModuleKey,
  enabled: boolean,
  note?: string,
  warnOnly = false,
): SalesHealthModule {
  return {
    key,
    enabled,
    status: enabled ? "HEALTHY" : warnOnly ? "WARNING" : "WARNING",
    note,
  };
}

export interface EvaluateSalesHealthInput {
  /** Optional probe results, when caller measured live signals. */
  dashboard_ok?: boolean;
  persistence_ok?: boolean;
  cron_ok?: boolean;
  tracer?: SofiaTracer;
}

export function evaluateSofiaSalesEngineHealth(
  input: EvaluateSalesHealthInput = {},
): SofiaSalesEngineHealth {
  const engineOn = flagOn("SOFIA_OPPORTUNITY_ENGINE_ENABLED");
  const hintsOn = flagOn("SOFIA_SALES_HINTS_ENABLED");
  const traceOn = flagOn("SOFIA_TRACE_MODE");

  const modules: SalesHealthModule[] = [
    mod("engine_enabled", engineOn, "SOFIA_OPPORTUNITY_ENGINE_ENABLED"),
    mod(
      "persistence",
      hintsOn && input.persistence_ok !== false,
      "sales_hint_events + sofia_opportunities",
      true,
    ),
    mod(
      "conversion_tracking",
      hintsOn,
      "attemptOpportunityConversion via notifyBookingForConversion",
      true,
    ),
    mod("lifecycle", true, "detected→applied→converted/ignored/expired"),
    mod("dashboard", input.dashboard_ok !== false, "/platform/sofia-qualidade", true),
    mod("traces", traceOn, "SOFIA_TRACE_MODE"),
    mod("cron", input.cron_ok !== false, "cleanup + mark_stale_opportunities daily", true),
    mod("readiness", true, "sofia-sales-readiness.server"),
  ];

  const enabledCount = modules.filter((m) => m.enabled).length;
  const score = Math.max(0, Math.min(100, Math.round((enabledCount / modules.length) * 100)));

  let status: SalesHealthStatus = "HEALTHY";
  if (!engineOn || !hintsOn) status = "WARNING";
  if (input.persistence_ok === false || input.dashboard_ok === false) status = "CRITICAL";

  const out: SofiaSalesEngineHealth = {
    status,
    score,
    version: SOFIA_SALES_ENGINE_VERSION,
    modules,
    evaluated_at: new Date().toISOString(),
  };

  input.tracer?.emit("sales_engine_health_checked", {
    status,
    score,
    version: SOFIA_SALES_ENGINE_VERSION,
    engine_enabled: engineOn,
    hints_enabled: hintsOn,
  });

  return out;
}
