// Sofia Manager — Shop Health Index & Executive Insights (PR-045).
//
// Pure analytic consolidator. Combines the already-aggregated outputs of the
// Sofia Manager modules (snapshot, trend analysis, alerts) into a single
// executive index ("Shop Health Index") with deterministic insights.
//
// SAFETY CONTRACT:
//  - Read-only. No I/O, no automation, no message dispatch.
//  - No WhatsApp, no email, no Slack, no campaigns.
//  - No generative AI. Deterministic rules only.
//  - Aggregates / enums only. Never PII.

import type { SofiaManagerSnapshot } from "@/lib/sofia/sofia-manager-core.server";
import type { SofiaManagerTrendAnalysis } from "@/lib/sofia/sofia-manager-trend-analyzer.server";
import type {
  SofiaManagerAlertsResult,
  SofiaManagerAlertSourceModule,
} from "@/lib/sofia/sofia-manager-alerts.server";
import { rotulo, TENDENCIA } from "@/lib/comum/rotulos";

/* -------------------------------------------------------------------------- */
/* Bands & thresholds                                                          */
/* -------------------------------------------------------------------------- */

export type ShopHealthBand =
  | "world_class"
  | "excellent"
  | "healthy"
  | "attention"
  | "warning"
  | "critical";

const SOFIA_SHOP_HEALTH_THRESHOLDS = {
  WORLD_CLASS_MIN: 92,
  EXCELLENT_MIN: 82,
  HEALTHY_MIN: 70,
  ATTENTION_MIN: 55,
  WARNING_MIN: 40,
  // Module weights (sum = 100).
  WEIGHTS: {
    operational: 18,
    relationship: 16,
    sales: 14,
    ai: 10,
    customer: 10,
    booking: 12,
    cache: 6,
    alerts: 8,
    trend: 6,
  },
} as const;

function bandForScore(score: number): ShopHealthBand {
  const s = clampScore(score);
  if (s >= SOFIA_SHOP_HEALTH_THRESHOLDS.WORLD_CLASS_MIN) return "world_class";
  if (s >= SOFIA_SHOP_HEALTH_THRESHOLDS.EXCELLENT_MIN) return "excellent";
  if (s >= SOFIA_SHOP_HEALTH_THRESHOLDS.HEALTHY_MIN) return "healthy";
  if (s >= SOFIA_SHOP_HEALTH_THRESHOLDS.ATTENTION_MIN) return "attention";
  if (s >= SOFIA_SHOP_HEALTH_THRESHOLDS.WARNING_MIN) return "warning";
  return "critical";
}

function clampScore(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/* -------------------------------------------------------------------------- */
/* Public types                                                                */
/* -------------------------------------------------------------------------- */

export interface SofiaShopHealthIndex {
  overall_index: number; // 0..100
  overall_band: ShopHealthBand;

  operational_score: number;
  relationship_score: number;
  sales_score: number;
  ai_score: number;
  customer_score: number;
  booking_score: number;
  cache_score: number;
  alerts_score: number;
  trend_score: number;

  recommendation: string;
  generated_at: string;
}

export type ExecutiveInsightKind = "strength" | "risk" | "impact" | "evolution" | "priority";

export interface ExecutiveInsight {
  kind: ExecutiveInsightKind;
  module: SofiaManagerAlertSourceModule | "overall" | "customer";
  title: string;
  detail: string;
  score: number;
}

export interface ExecutiveInsights {
  generated_at: string;
  strengths: ExecutiveInsight[];
  risks: ExecutiveInsight[];
  top_impactful_modules: ExecutiveInsight[];
  evolution: ExecutiveInsight[];
  priorities: ExecutiveInsight[];
}

export interface ShopHealthInput {
  snapshot: SofiaManagerSnapshot | null;
  trend: SofiaManagerTrendAnalysis | null;
  alerts: SofiaManagerAlertsResult | null;
}

/* -------------------------------------------------------------------------- */
/* Sub-score derivations (reuse aggregator outputs)                            */
/* -------------------------------------------------------------------------- */

function operationalScore(snapshot: SofiaManagerSnapshot | null): number {
  if (!snapshot) return 0;
  // Operational = média ponderada de concierge + ai + booking + cache.
  const parts = [
    snapshot.concierge_health.score,
    snapshot.ai_health.score,
    snapshot.booking_health.score,
    snapshot.cache_health.score,
  ];
  return clampScore(parts.reduce((a, b) => a + b, 0) / parts.length);
}

function customerScore(snapshot: SofiaManagerSnapshot | null): number {
  if (!snapshot) return 0;
  // Customer = relationship + conversation (experiência percebida).
  const parts = [snapshot.relationship_health.score, snapshot.conversation_health.score];
  return clampScore(parts.reduce((a, b) => a + b, 0) / parts.length);
}

function alertsScore(alerts: SofiaManagerAlertsResult | null): number {
  if (!alerts) return 100;
  const { critical, warning, info } = alerts.aggregate.by_severity;
  // Penaliza alertas — crítico pesa mais.
  const penalty = critical * 12 + warning * 5 + info * 1;
  return clampScore(100 - penalty);
}

function trendScore(trend: SofiaManagerTrendAnalysis | null): number {
  if (!trend) return 60;
  switch (trend.trend_direction) {
    case "improving":
      return clampScore(80 + Math.min(20, trend.trend_strength / 5));
    case "stable":
      return 70;
    case "volatile":
      return 50;
    case "degrading":
      return clampScore(30 - Math.min(20, trend.trend_strength / 5));
    case "unknown":
    default:
      return 60;
  }
}

/* -------------------------------------------------------------------------- */
/* Index builder                                                               */
/* -------------------------------------------------------------------------- */

export function computeShopHealthIndex(input: ShopHealthInput): SofiaShopHealthIndex {
  const { snapshot, trend, alerts } = input;

  const op = operationalScore(snapshot);
  const rel = snapshot?.relationship_health.score ?? 0;
  const sal = snapshot?.sales_health.score ?? 0;
  const ai = snapshot?.ai_health.score ?? 0;
  const cust = customerScore(snapshot);
  const bk = snapshot?.booking_health.score ?? 0;
  const ca = snapshot?.cache_health.score ?? 0;
  const al = alertsScore(alerts);
  const tr = trendScore(trend);

  const W = SOFIA_SHOP_HEALTH_THRESHOLDS.WEIGHTS;
  const weighted =
    op * W.operational +
    rel * W.relationship +
    sal * W.sales +
    ai * W.ai +
    cust * W.customer +
    bk * W.booking +
    ca * W.cache +
    al * W.alerts +
    tr * W.trend;
  const totalWeight =
    W.operational +
    W.relationship +
    W.sales +
    W.ai +
    W.customer +
    W.booking +
    W.cache +
    W.alerts +
    W.trend;
  const overall = clampScore(weighted / totalWeight);
  const band = bandForScore(overall);

  return {
    overall_index: overall,
    overall_band: band,
    operational_score: op,
    relationship_score: rel,
    sales_score: sal,
    ai_score: ai,
    customer_score: cust,
    booking_score: bk,
    cache_score: ca,
    alerts_score: al,
    trend_score: tr,
    recommendation: recommendationFor(band),
    generated_at: new Date().toISOString(),
  };
}

function recommendationFor(band: ShopHealthBand): string {
  switch (band) {
    case "world_class":
      return "Manter o nível: proteger o que está funcionando e monitorar tendências.";
    case "excellent":
      return "Otimizar pequenos pontos fracos para alcançar world class.";
    case "healthy":
      return "Reforçar módulos de menor pontuação para subir de banda.";
    case "attention":
      return "Priorizar módulos com nota abaixo de 60 e revisar a tendência.";
    case "warning":
      return "Tomar ação corretiva imediata sobre módulos em alerta.";
    case "critical":
    default:
      return "Mobilizar revisão executiva: múltiplos módulos comprometidos.";
  }
}

/* -------------------------------------------------------------------------- */
/* Executive insights                                                          */
/* -------------------------------------------------------------------------- */

type ModuleEntry = {
  module: ExecutiveInsight["module"];
  label: string;
  score: number;
};

function moduleEntries(index: SofiaShopHealthIndex): ModuleEntry[] {
  return [
    { module: "overall", label: "Operacional", score: index.operational_score },
    { module: "relationship", label: "Relacionamento", score: index.relationship_score },
    { module: "sales", label: "Vendas", score: index.sales_score },
    { module: "ai", label: "IA", score: index.ai_score },
    { module: "customer", label: "Cliente", score: index.customer_score },
    { module: "booking", label: "Agenda", score: index.booking_score },
    { module: "cache", label: "Memória rápida", score: index.cache_score },
  ];
}

export function generateExecutiveInsights(
  input: ShopHealthInput,
  index: SofiaShopHealthIndex,
): ExecutiveInsights {
  const entries = moduleEntries(index);
  const sortedDesc = [...entries].sort((a, b) => b.score - a.score);
  const sortedAsc = [...entries].sort((a, b) => a.score - b.score);

  const strengths: ExecutiveInsight[] = sortedDesc
    .filter((e) => e.score >= 75)
    .slice(0, 3)
    .map((e) => ({
      kind: "strength",
      module: e.module,
      title: `${e.label}: ponto forte`,
      detail: `Nota ${e.score}/100 — acima do esperado.`,
      score: e.score,
    }));

  const risks: ExecutiveInsight[] = sortedAsc
    .filter((e) => e.score < 60)
    .slice(0, 3)
    .map((e) => ({
      kind: "risk",
      module: e.module,
      title: `${e.label} em risco`,
      detail: `Nota ${e.score}/100 — abaixo do limite operacional.`,
      score: e.score,
    }));

  // Top impactful modules = maior distância de 100, ponderada por peso.
  const W = SOFIA_SHOP_HEALTH_THRESHOLDS.WEIGHTS;
  const weightByModule: Record<ExecutiveInsight["module"], number> = {
    overall: W.operational,
    relationship: W.relationship,
    sales: W.sales,
    ai: W.ai,
    customer: W.customer,
    booking: W.booking,
    cache: W.cache,
    trend: W.trend,
    concierge: W.operational,
    conversation: W.customer,
    recommendations: W.alerts,
    reviews: W.alerts,
  };
  const topImpact: ExecutiveInsight[] = [...entries]
    .map((e) => ({ ...e, impact: (100 - e.score) * (weightByModule[e.module] ?? 1) }))
    .sort((a, b) => b.impact - a.impact)
    .slice(0, 3)
    .map((e) => ({
      kind: "impact",
      module: e.module,
      title: `${e.label} impacta índice`,
      detail: `Peso ${weightByModule[e.module] ?? 0} · nota ${e.score}/100.`,
      score: e.score,
    }));

  const trend = input.trend;
  const evolution: ExecutiveInsight[] = trend
    ? [
        {
          kind: "evolution",
          module: "overall",
          title: `Tendência: ${rotulo(TENDENCIA, trend.trend_direction)}`,
          detail: `Variação de ${trend.score_delta} na nota em ${trend.window_days} dias.`,
          score: index.overall_index,
        },
      ]
    : [];

  const priorities: ExecutiveInsight[] = risks.map((r) => ({
    ...r,
    kind: "priority",
    title: `Priorizar ${r.title.replace(" em risco", "")}`,
    detail: `Plano corretivo recomendado para subir a nota (${r.score}/100).`,
  }));

  return {
    generated_at: new Date().toISOString(),
    strengths,
    risks,
    top_impactful_modules: topImpact,
    evolution,
    priorities,
  };
}
