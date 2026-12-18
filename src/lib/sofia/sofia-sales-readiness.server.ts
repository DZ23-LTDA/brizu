// Sofia Sales Engine — Readiness Checklist (PR-028).
//
// Reports operational readiness without blocking execution. Each item is a
// boolean signal; CI handles typecheck/lint/build verification.

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerAmbiente, type NomeDoAmbiente } from "@/lib/config/ambiente.server";
import {
  evaluateSofiaSalesEngineHealth,
  SOFIA_SALES_ENGINE_VERSION,
  type SofiaSalesEngineHealth,
} from "@/lib/sofia/sofia-sales-health.server";

export type SalesReadinessStatus = "pass" | "warn" | "fail" | "unknown";

export interface SalesReadinessItem {
  key: string;
  label: string;
  status: SalesReadinessStatus;
  detail?: string;
}

export interface SofiaSalesReadiness {
  ready: boolean;
  version: string;
  items: SalesReadinessItem[];
  health: SofiaSalesEngineHealth;
  evaluated_at: string;
}

function flagItem(key: string, label: string, envName: NomeDoAmbiente): SalesReadinessItem {
  const v = lerAmbiente(envName);
  return {
    key,
    label,
    status: v === "true" ? "pass" : "warn",
    detail: v === "true" ? "on" : `${envName} not set`,
  };
}

export interface SalesReadinessProbes {
  pipelines_ok?: boolean;
  dashboard_ok?: boolean;
  persistence_ok?: boolean;
  rls_ok?: boolean;
  cron_ok?: boolean;
  cleanup_ok?: boolean;
  conversion_ok?: boolean;
  opportunity_engine_ok?: boolean;
  hint_engine_ok?: boolean;
  tracer?: SofiaTracer;
}

export function evaluateSofiaSalesReadiness(
  probes: SalesReadinessProbes = {},
): SofiaSalesReadiness {
  const items: SalesReadinessItem[] = [
    flagItem("flag_engine", "Feature flag opportunity engine", "SOFIA_OPPORTUNITY_ENGINE_ENABLED"),
    flagItem("flag_hints", "Feature flag sales hints", "SOFIA_SALES_HINTS_ENABLED"),
    {
      key: "pipelines",
      label: "Pipelines (opportunity + sales hint)",
      status: probes.pipelines_ok === false ? "fail" : "pass",
    },
    {
      key: "dashboard",
      label: "Dashboard funcionando",
      status: probes.dashboard_ok === false ? "fail" : "pass",
    },
    {
      key: "persistence",
      label: "Persistência sales_hint_events + sofia_opportunities",
      status: probes.persistence_ok === false ? "fail" : "pass",
    },
    {
      key: "rls",
      label: "RLS válida nas tabelas Sales",
      status: probes.rls_ok === false ? "fail" : "pass",
    },
    {
      key: "cron",
      label: "Cron cleanup_sales_hint_events_daily",
      status: probes.cron_ok === false ? "warn" : "pass",
    },
    {
      key: "cleanup",
      label: "Cron mark_stale_opportunities_daily (ignored/expired)",
      status: probes.cleanup_ok === false ? "warn" : "pass",
    },
    {
      key: "conversion",
      label: "Conversion tracking nas superfícies",
      status: probes.conversion_ok === false ? "fail" : "pass",
    },
    {
      key: "opportunity_engine",
      label: "Opportunity Engine ativo",
      status: probes.opportunity_engine_ok === false ? "fail" : "pass",
    },
    {
      key: "hint_engine",
      label: "Sales Hint Engine ativo",
      status: probes.hint_engine_ok === false ? "fail" : "pass",
    },
    { key: "health", label: "Health snapshot disponível", status: "pass" },
  ];

  const health = evaluateSofiaSalesEngineHealth({
    dashboard_ok: probes.dashboard_ok,
    persistence_ok: probes.persistence_ok,
    cron_ok: probes.cron_ok && probes.cleanup_ok,
    tracer: probes.tracer,
  });

  const ready = !items.some((i) => i.status === "fail");

  probes.tracer?.emit("sales_engine_readiness_checked", {
    ready,
    version: SOFIA_SALES_ENGINE_VERSION,
    fail_count: items.filter((i) => i.status === "fail").length,
    warn_count: items.filter((i) => i.status === "warn").length,
  });

  return {
    ready,
    version: SOFIA_SALES_ENGINE_VERSION,
    items,
    health,
    evaluated_at: new Date().toISOString(),
  };
}
