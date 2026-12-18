// Sofia Manager — Operational Alert Routing (PR-044).
//
// Pure consolidator. Reads already-aggregated signals from existing
// modules (snapshot, trend analysis) and emits internal operational
// alerts for the platform dashboard.
//
// SAFETY CONTRACT (advisory only):
//  - Read-only. No I/O, no automation, no message dispatch.
//  - No WhatsApp, no email, no Slack, no campaigns.
//  - Returns enums/counters only — never PII.

import type {
  SofiaManagerSnapshot,
  SofiaManagerStatus,
} from "@/lib/sofia/sofia-manager-core.server";
import type { SofiaManagerTrendAnalysis } from "@/lib/sofia/sofia-manager-trend-analyzer.server";
import { MODULO, rotulo, SAUDE_DA_SOFIA, TENDENCIA } from "@/lib/comum/rotulos";

/* -------------------------------------------------------------------------- */
/* Public types                                                               */
/* -------------------------------------------------------------------------- */

export type SofiaManagerAlertType =
  | "health_drop"
  | "trend_degrading"
  | "recommendation_backlog"
  | "review_backlog"
  | "cache_problem"
  | "booking_problem"
  | "relationship_problem"
  | "sales_problem"
  | "conversation_problem"
  | "ai_problem";

export type SofiaManagerAlertSeverity = "info" | "warning" | "critical";

export type SofiaManagerAlertSourceModule =
  | "overall"
  | "trend"
  | "relationship"
  | "sales"
  | "concierge"
  | "ai"
  | "booking"
  | "conversation"
  | "cache"
  | "recommendations"
  | "reviews";

export interface SofiaManagerAlert {
  type: SofiaManagerAlertType;
  severity: SofiaManagerAlertSeverity;
  source_module: SofiaManagerAlertSourceModule;
  title: string;
  summary: string;
  recommendation: string;
  score: number; // 0..100 — relevant module score (or overall)
  created_at: string;
}

export interface ManagerAlertsAggregate {
  total: number;
  by_severity: Record<SofiaManagerAlertSeverity, number>;
  by_module: Record<SofiaManagerAlertSourceModule, number>;
  by_type: Record<SofiaManagerAlertType, number>;
  top_recommendations: Array<{ recommendation: string; count: number }>;
}

export interface SofiaManagerAlertsResult {
  generated_at: string;
  shop_id: string | null;
  alerts: SofiaManagerAlert[];
  aggregate: ManagerAlertsAggregate;
}

/* -------------------------------------------------------------------------- */
/* Thresholds                                                                 */
/* -------------------------------------------------------------------------- */

const SOFIA_MANAGER_ALERT_THRESHOLDS = {
  MODULE_CRITICAL: 40,
  MODULE_WARNING: 60,
  OVERALL_CRITICAL: 40,
  OVERALL_WARNING: 60,
  REVIEW_BACKLOG_WARNING: 10,
  REVIEW_BACKLOG_CRITICAL: 25,
  RECOMMENDATION_BACKLOG_WARNING: 10,
  RECOMMENDATION_BACKLOG_CRITICAL: 25,
} as const;

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function severityForScore(score: number): SofiaManagerAlertSeverity | null {
  if (!Number.isFinite(score) || score <= 0) return null;
  if (score < SOFIA_MANAGER_ALERT_THRESHOLDS.MODULE_CRITICAL) return "critical";
  if (score < SOFIA_MANAGER_ALERT_THRESHOLDS.MODULE_WARNING) return "warning";
  return null;
}

function severityForBacklog(
  count: number,
  warn: number,
  crit: number,
): SofiaManagerAlertSeverity | null {
  if (count >= crit) return "critical";
  if (count >= warn) return "warning";
  return null;
}

function statusSeverity(status: SofiaManagerStatus): SofiaManagerAlertSeverity | null {
  if (status === "critical") return "critical";
  if (status === "warning") return "warning";
  return null;
}

const emptyAggregate = (): ManagerAlertsAggregate => ({
  total: 0,
  by_severity: { info: 0, warning: 0, critical: 0 },
  by_module: {
    overall: 0,
    trend: 0,
    relationship: 0,
    sales: 0,
    concierge: 0,
    ai: 0,
    booking: 0,
    conversation: 0,
    cache: 0,
    recommendations: 0,
    reviews: 0,
  },
  by_type: {
    health_drop: 0,
    trend_degrading: 0,
    recommendation_backlog: 0,
    review_backlog: 0,
    cache_problem: 0,
    booking_problem: 0,
    relationship_problem: 0,
    sales_problem: 0,
    conversation_problem: 0,
    ai_problem: 0,
  },
  top_recommendations: [],
});

/* -------------------------------------------------------------------------- */
/* Engine                                                                     */
/* -------------------------------------------------------------------------- */

export interface EvaluateManagerAlertsInput {
  snapshot: SofiaManagerSnapshot | null;
  trend: SofiaManagerTrendAnalysis | null;
  shopId?: string | null;
}

type ModuleAlertSpec = {
  type: SofiaManagerAlertType;
  module: SofiaManagerAlertSourceModule;
  label: string;
  score: number;
  status: SofiaManagerStatus;
};

export function evaluateManagerAlerts(input: EvaluateManagerAlertsInput): SofiaManagerAlertsResult {
  const now = new Date().toISOString();
  const alerts: SofiaManagerAlert[] = [];
  const { snapshot, trend } = input;
  const shopId = input.shopId ?? null;

  // Overall health drop
  if (snapshot) {
    const overallSeverity =
      snapshot.overall_score < SOFIA_MANAGER_ALERT_THRESHOLDS.OVERALL_CRITICAL
        ? "critical"
        : snapshot.overall_score < SOFIA_MANAGER_ALERT_THRESHOLDS.OVERALL_WARNING
          ? "warning"
          : null;
    if (overallSeverity) {
      alerts.push({
        type: "health_drop",
        severity: overallSeverity,
        source_module: "overall",
        title: "Saúde geral abaixo do esperado",
        summary: `Nota geral ${snapshot.overall_score}/100 (${rotulo(SAUDE_DA_SOFIA, snapshot.overall_status).toLowerCase()}).`,
        recommendation: "Revisar os módulos com menor nota e priorizar a mitigação.",
        score: snapshot.overall_score,
        created_at: now,
      });
    }

    const moduleSpecs: ModuleAlertSpec[] = [
      {
        type: "relationship_problem",
        module: "relationship",
        label: "Relacionamento",
        score: snapshot.relationship_health.score,
        status: snapshot.relationship_health.status,
      },
      {
        type: "sales_problem",
        module: "sales",
        label: "Vendas",
        score: snapshot.sales_health.score,
        status: snapshot.sales_health.status,
      },
      {
        type: "ai_problem",
        module: "ai",
        label: "IA",
        score: snapshot.ai_health.score,
        status: snapshot.ai_health.status,
      },
      {
        type: "booking_problem",
        module: "booking",
        label: "Agenda",
        score: snapshot.booking_health.score,
        status: snapshot.booking_health.status,
      },
      {
        type: "conversation_problem",
        module: "conversation",
        label: "Conversa",
        score: snapshot.conversation_health.score,
        status: snapshot.conversation_health.status,
      },
      {
        type: "cache_problem",
        module: "cache",
        label: "Memória rápida",
        score: snapshot.cache_health.score,
        status: snapshot.cache_health.status,
      },
    ];

    for (const spec of moduleSpecs) {
      const sev = severityForScore(spec.score) ?? statusSeverity(spec.status);
      if (!sev) continue;
      alerts.push({
        type: spec.type,
        severity: sev,
        source_module: spec.module,
        title: `${spec.label}: ${rotulo(SAUDE_DA_SOFIA, spec.status).toLowerCase()}`,
        summary: `Nota ${spec.score}/100 abaixo do limite operacional.`,
        recommendation:
          sev === "critical"
            ? `Investigar agora: ${spec.label}.`
            : `Acompanhar: ${spec.label}. Revisar tendências.`,
        score: spec.score,
        created_at: now,
      });
    }

    // Backlogs
    const reviewSev = severityForBacklog(
      snapshot.pending_reviews,
      SOFIA_MANAGER_ALERT_THRESHOLDS.REVIEW_BACKLOG_WARNING,
      SOFIA_MANAGER_ALERT_THRESHOLDS.REVIEW_BACKLOG_CRITICAL,
    );
    if (reviewSev) {
      alerts.push({
        type: "review_backlog",
        severity: reviewSev,
        source_module: "reviews",
        title: "Fila de revisões acumulada",
        summary: `${snapshot.pending_reviews} recomendações aguardando revisão.`,
        recommendation: "Triagem manual da fila de reviews da Sofia.",
        score: Math.max(0, 100 - snapshot.pending_reviews * 4),
        created_at: now,
      });
    }

    const recSev = severityForBacklog(
      snapshot.recommendations_pending,
      SOFIA_MANAGER_ALERT_THRESHOLDS.RECOMMENDATION_BACKLOG_WARNING,
      SOFIA_MANAGER_ALERT_THRESHOLDS.RECOMMENDATION_BACKLOG_CRITICAL,
    );
    if (recSev) {
      alerts.push({
        type: "recommendation_backlog",
        severity: recSev,
        source_module: "recommendations",
        title: "Recomendações pendentes acumuladas",
        summary: `${snapshot.recommendations_pending} recomendações aguardando decisão.`,
        recommendation: "Processar recomendações ou ajustar política.",
        score: Math.max(0, 100 - snapshot.recommendations_pending * 4),
        created_at: now,
      });
    }
  }

  // Trend signal
  if (trend) {
    if (trend.trend_direction === "degrading" || trend.status_transition.kind === "critical") {
      const sev: SofiaManagerAlertSeverity =
        trend.status_transition.kind === "critical" ? "critical" : "warning";
      alerts.push({
        type: "trend_degrading",
        severity: sev,
        source_module: "trend",
        title: "Tendência em degradação",
        summary: `Direção ${rotulo(TENDENCIA, trend.trend_direction)} · variação de ${trend.score_delta} na nota · de ${rotulo(SAUDE_DA_SOFIA, trend.status_transition.from)} para ${rotulo(SAUDE_DA_SOFIA, trend.status_transition.to)}.`,
        recommendation: trend.recommendation,
        score: trend.current_score,
        created_at: now,
      });
    }

    for (const m of trend.critical_modules) {
      alerts.push({
        type: "health_drop",
        severity: "critical",
        source_module: (m.module as SofiaManagerAlertSourceModule) ?? "overall",
        title: `Módulo ${rotulo(MODULO, m.module)} crítico (tendência)`,
        summary: `Nota atual ${m.current_avg}/100 (variação de ${m.delta}).`,
        recommendation: "Investigar o módulo crítico apontado pela análise de tendência.",
        score: m.current_avg,
        created_at: now,
      });
    }
  }

  // Aggregate
  const aggregate = emptyAggregate();
  for (const a of alerts) {
    aggregate.total += 1;
    aggregate.by_severity[a.severity] += 1;
    aggregate.by_module[a.source_module] += 1;
    aggregate.by_type[a.type] += 1;
  }

  const recCounts = new Map<string, number>();
  for (const a of alerts) {
    recCounts.set(a.recommendation, (recCounts.get(a.recommendation) ?? 0) + 1);
  }
  aggregate.top_recommendations = Array.from(recCounts.entries())
    .map(([recommendation, count]) => ({ recommendation, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  return {
    generated_at: now,
    shop_id: shopId,
    alerts,
    aggregate,
  };
}
