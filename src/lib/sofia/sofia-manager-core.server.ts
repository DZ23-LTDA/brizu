// Sofia Manager Core — Operational Intelligence Foundation (PR-041).
//
// Pure aggregator that consolidates ALL existing Sofia health indicators
// into a single operational snapshot. Reuses existing dashboard/health
// aggregators — never re-implements rules.
//
// SAFETY CONTRACT:
//  - Read-only. No writes, no automation, no message dispatch.
//  - No PII: only enums, scores, booleans, timestamps and counters.
//  - Pure function over already-aggregated inputs. Network I/O lives in
//    the server function caller, not here.

import type { SofiaQualityDashboard } from "@/lib/sofia/sofia-quality-dashboard.functions";
import type { SofiaSalesDashboard } from "@/lib/sofia/sofia-sales-dashboard.functions";
import type { SofiaOpportunityDashboard } from "@/lib/sofia/sofia-opportunity-dashboard.functions";
import type { SofiaRelationshipDashboard } from "@/lib/sofia/sofia-relationship-dashboard.functions";
import type { SofiaConciergeStatus } from "@/lib/sofia/sofia-concierge-status.functions";
import type { SofiaSalesReadiness } from "@/lib/sofia/sofia-sales-status.functions";

export const SOFIA_MANAGER_VERSION = "1.0.0-pr041";

export type SofiaManagerStatus = "excellent" | "healthy" | "attention" | "warning" | "critical";

export type SofiaManagerModuleKey =
  | "relationship"
  | "sales"
  | "concierge"
  | "ai"
  | "booking"
  | "conversation"
  | "cache";

export interface SofiaManagerModuleHealth {
  key: SofiaManagerModuleKey;
  score: number; // 0..100
  status: SofiaManagerStatus;
  note?: string;
}

export interface SofiaManagerSnapshot {
  generated_at: string;
  manager_version: string;
  overall_score: number; // 0..100
  overall_status: SofiaManagerStatus;

  // Per-module health
  relationship_health: SofiaManagerModuleHealth;
  sales_health: SofiaManagerModuleHealth;
  concierge_health: SofiaManagerModuleHealth;
  ai_health: SofiaManagerModuleHealth;
  booking_health: SofiaManagerModuleHealth;
  conversation_health: SofiaManagerModuleHealth;
  cache_health: SofiaManagerModuleHealth;

  // Indicators
  alerts_count: number;
  pending_reviews: number;
  recommendations_pending: number;
  relationship_score: number; // 0..100
  sales_score: number; // 0..100
  conversation_score: number; // 0..100
}

/* -------------------------------------------------------------------------- */
/* Thresholds (centralized)                                                   */
/* -------------------------------------------------------------------------- */

const SOFIA_MANAGER_THRESHOLDS = {
  EXCELLENT_MIN: 90,
  HEALTHY_MIN: 75,
  ATTENTION_MIN: 60,
  WARNING_MIN: 40,
} as const;

function scoreToStatus(score: number): SofiaManagerStatus {
  const s = clamp(score, 0, 100);
  if (s >= SOFIA_MANAGER_THRESHOLDS.EXCELLENT_MIN) return "excellent";
  if (s >= SOFIA_MANAGER_THRESHOLDS.HEALTHY_MIN) return "healthy";
  if (s >= SOFIA_MANAGER_THRESHOLDS.ATTENTION_MIN) return "attention";
  if (s >= SOFIA_MANAGER_THRESHOLDS.WARNING_MIN) return "warning";
  return "critical";
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function module(
  key: SofiaManagerModuleKey,
  score: number,
  note?: string,
): SofiaManagerModuleHealth {
  const clamped = clamp(score, 0, 100);
  return { key, score: clamped, status: scoreToStatus(clamped), note };
}

/* -------------------------------------------------------------------------- */
/* Aggregator                                                                  */
/* -------------------------------------------------------------------------- */

export interface ComputeManagerHealthInput {
  concierge: SofiaConciergeStatus | null;
  quality: SofiaQualityDashboard | null;
  sales: SofiaSalesDashboard | null;
  opportunities: SofiaOpportunityDashboard | null;
  relationship: SofiaRelationshipDashboard | null;
  salesEngine: SofiaSalesReadiness | null;
}

/**
 * Consolidates the existing aggregators into per-module health entries.
 * Pure function — no I/O, no side effects.
 */
function computeSofiaManagerHealth(
  input: ComputeManagerHealthInput,
): Pick<
  SofiaManagerSnapshot,
  | "relationship_health"
  | "sales_health"
  | "concierge_health"
  | "ai_health"
  | "booking_health"
  | "conversation_health"
  | "cache_health"
> {
  // Concierge — reuse pre-computed health score (already 0..100).
  const conciergeScore = input.concierge?.health.score ?? 0;
  const conciergeNote = input.concierge?.health.status ?? "unknown";

  // AI / readiness — derived from concierge readiness items + sales engine.
  const ready = input.concierge?.readiness.ready ? 100 : 60;
  const salesReady = input.salesEngine?.ready ? 100 : 60;
  const aiScore = Math.round((ready + salesReady) / 2);

  // Booking — driven by the sales engine readiness composite (already 0..100).
  const bookingScore = input.salesEngine?.health.score ?? 0;

  // Conversation — reuse quality avg_score directly when present.
  const conversationScore = input.quality?.has_data ? clamp(input.quality.avg_score, 0, 100) : 0;

  // Cache — reuse concierge module flag (turn_cache + persistence).
  const cacheModule = input.concierge?.health.modules.find((m) => m.key === "turn_cache");
  const persistenceModule = input.concierge?.health.modules.find((m) => m.key === "persistence");
  const cacheScore = (cacheModule?.enabled ? 60 : 30) + (persistenceModule?.enabled ? 40 : 20);

  // Relationship — reuse avg_score from relationship dashboard.
  const relationshipScore = input.relationship ? clamp(input.relationship.avg_score, 0, 100) : 0;

  // Sales — derive from sales dashboard avg_confidence + opportunity health.
  const salesAvgConfidence = input.sales?.has_data ? clamp(input.sales.avg_confidence, 0, 100) : 0;
  const opportunitiesActive = input.opportunities ? 80 : 50;
  const salesScore = Math.round((salesAvgConfidence + opportunitiesActive) / 2);

  return {
    relationship_health: module("relationship", relationshipScore, "avg_score reused"),
    sales_health: module("sales", salesScore, "confidence + opportunities"),
    concierge_health: module("concierge", conciergeScore, conciergeNote),
    ai_health: module("ai", aiScore, "readiness composite"),
    booking_health: module("booking", bookingScore, "sales engine flags"),
    conversation_health: module("conversation", conversationScore, "quality avg_score"),
    cache_health: module("cache", cacheScore, "turn_cache + persistence flags"),
  };
}

/**
 * Builds the full SofiaManagerSnapshot, including overall score, status,
 * and consolidated indicators. Pure.
 */
export function buildSofiaManagerSnapshot(input: ComputeManagerHealthInput): SofiaManagerSnapshot {
  const health = computeSofiaManagerHealth(input);

  const moduleScores = [
    health.relationship_health.score,
    health.sales_health.score,
    health.concierge_health.score,
    health.ai_health.score,
    health.booking_health.score,
    health.conversation_health.score,
    health.cache_health.score,
  ];
  const overallScore = clamp(
    moduleScores.reduce((acc, v) => acc + v, 0) / moduleScores.length,
    0,
    100,
  );

  // Indicators reused from existing aggregators.
  const conciergeAlerts = input.concierge?.health.alerts.length ?? 0;
  const driftAlerts = input.relationship?.alerts.alerts_generated ?? 0;
  const alertsCount = conciergeAlerts + driftAlerts;

  const pendingReviews = input.relationship?.review.pending ?? 0;
  const recommendationsPending =
    input.relationship?.action_policy.by_status?.recommended ?? pendingReviews;

  return {
    generated_at: new Date().toISOString(),
    manager_version: SOFIA_MANAGER_VERSION,
    overall_score: overallScore,
    overall_status: scoreToStatus(overallScore),

    ...health,

    alerts_count: alertsCount,
    pending_reviews: pendingReviews,
    recommendations_pending: recommendationsPending,
    relationship_score: health.relationship_health.score,
    sales_score: health.sales_health.score,
    conversation_score: health.conversation_health.score,
  };
}
