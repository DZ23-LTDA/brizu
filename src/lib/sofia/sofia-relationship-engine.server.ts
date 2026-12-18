// Sofia Relationship Engine — Relationship Health (PR-029).
//
// First component of the Relationship Engine. Computes a customer/shop
// relationship snapshot from data ALREADY loaded by the cognitive pipeline
// (customer profile + history points). Read-only, advisory, never sends
// WhatsApp, never creates campaigns, never alters Sofia behavior, prompts,
// or tools.
//
// SAFETY CONTRACT:
//  - No new queries. Inputs must come from the request pipeline.
//  - Never logs/traces PII: phone, email, name, messages, prompts, tokens,
//    secrets. Traces only opaque aggregates.

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import type {
  CustomerHistoryPoint,
  SofiaCustomerProfile,
} from "@/lib/sofia/sofia-customer-profile.server";

export type RelationshipBand = "excellent" | "good" | "regular" | "attention" | "critical";

export type RiskLevel = "low" | "medium" | "high" | "critical";

export type LoyaltyStrength = "none" | "weak" | "moderate" | "strong";
export type EngagementLevel = "low" | "medium" | "high";
export type RecurrenceLevel = "sporadic" | "occasional" | "regular" | "frequent";

export type RelationshipRecommendation =
  | "maintain"
  | "nurture"
  | "reactivate"
  | "recover"
  | "monitor";

export interface RelationshipHealth {
  version: "v1";
  relationship_score: number; // 0..100
  relationship_band: RelationshipBand;
  loyalty_strength: LoyaltyStrength;
  engagement_level: EngagementLevel;
  recurrence_level: RecurrenceLevel;
  inactivity_risk: RiskLevel;
  churn_risk: RiskLevel;
  recovery_priority: RiskLevel;
  recommendation: RelationshipRecommendation;
  days_since_last_visit: number | null;
  history_size: number;
  confidence: number; // 0..1
  updated_at: string;
}

export interface ComputeRelationshipHealthInput {
  profile?: SofiaCustomerProfile | null;
  history?: ReadonlyArray<CustomerHistoryPoint>;
  loyalty?: { active?: boolean; points?: number | null } | null;
  totalCompleted?: number | null;
  totalNoShows?: number | null;
  tracer?: SofiaTracer;
  /** Opaque scope for trace tagging — never PII. */
  scope?: { shop_id?: string | null; thread_id?: string | null } | null;
}

const DAY_MS = 86_400_000;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}

function daysSince(iso?: string | null): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((Date.now() - t) / DAY_MS));
}

function lastVisitAt(history: ReadonlyArray<CustomerHistoryPoint>): string | null {
  let best: number | null = null;
  for (const h of history) {
    if (!h.starts_at) continue;
    const t = Date.parse(h.starts_at);
    if (!Number.isFinite(t)) continue;
    if (best === null || t > best) best = t;
  }
  return best === null ? null : new Date(best).toISOString();
}

function bandFromScore(score: number): RelationshipBand {
  if (score >= 85) return "excellent";
  if (score >= 70) return "good";
  if (score >= 50) return "regular";
  if (score >= 30) return "attention";
  return "critical";
}

function loyaltyStrength(loyalty: ComputeRelationshipHealthInput["loyalty"]): LoyaltyStrength {
  if (!loyalty?.active) return "none";
  const pts = Number(loyalty.points ?? 0);
  if (pts >= 500) return "strong";
  if (pts >= 150) return "moderate";
  return "weak";
}

function engagementLevel(historySize: number, completed: number): EngagementLevel {
  const total = Math.max(historySize, completed);
  if (total >= 12) return "high";
  if (total >= 4) return "medium";
  return "low";
}

function recurrenceLevel(avgDays: number | null, frequency: number): RecurrenceLevel {
  if (frequency >= 3 || (avgDays !== null && avgDays > 0 && avgDays <= 21)) return "frequent";
  if (frequency >= 1.5 || (avgDays !== null && avgDays <= 45)) return "regular";
  if (frequency >= 0.5 || (avgDays !== null && avgDays <= 90)) return "occasional";
  return "sporadic";
}

function inactivityRisk(daysSinceLast: number | null, avgDays: number | null): RiskLevel {
  if (daysSinceLast === null) return "medium";
  const baseline = avgDays && avgDays > 0 ? avgDays : 45;
  const ratio = daysSinceLast / baseline;
  if (ratio >= 4) return "critical";
  if (ratio >= 2.5) return "high";
  if (ratio >= 1.5) return "medium";
  return "low";
}

function churnRisk(inactivity: RiskLevel, noShowRate: number, loyalty: LoyaltyStrength): RiskLevel {
  let score = 0;
  if (inactivity === "critical") score += 3;
  else if (inactivity === "high") score += 2;
  else if (inactivity === "medium") score += 1;
  if (noShowRate >= 0.3) score += 2;
  else if (noShowRate >= 0.15) score += 1;
  if (loyalty === "none") score += 1;
  if (loyalty === "strong") score -= 1;
  if (score >= 5) return "critical";
  if (score >= 3) return "high";
  if (score >= 1) return "medium";
  return "low";
}

function recoveryPriority(
  churn: RiskLevel,
  historySize: number,
  loyalty: LoyaltyStrength,
): RiskLevel {
  // Reward customers with prior relationship and loyalty when they slip.
  const churnWeight = churn === "critical" ? 3 : churn === "high" ? 2 : churn === "medium" ? 1 : 0;
  const valueWeight =
    (historySize >= 8 ? 2 : historySize >= 3 ? 1 : 0) +
    (loyalty === "strong" ? 2 : loyalty === "moderate" ? 1 : 0);
  const total = churnWeight + valueWeight;
  if (total >= 5) return "critical";
  if (total >= 3) return "high";
  if (total >= 1) return "medium";
  return "low";
}

function recommendation(
  band: RelationshipBand,
  churn: RiskLevel,
  recovery: RiskLevel,
): RelationshipRecommendation {
  if (recovery === "critical" || churn === "critical") return "recover";
  if (band === "attention" || churn === "high") return "reactivate";
  if (band === "regular") return "nurture";
  if (band === "good" || band === "excellent") return "maintain";
  return "monitor";
}

export function computeRelationshipHealth(
  input: ComputeRelationshipHealthInput,
): RelationshipHealth {
  const history = input.history ?? [];
  const historySize = history.length;
  const completed = Math.max(0, Number(input.totalCompleted ?? historySize) || 0);
  const noShows = Math.max(0, Number(input.totalNoShows ?? 0) || 0);
  const noShowRate = completed + noShows > 0 ? noShows / (completed + noShows) : 0;

  const lastIso = lastVisitAt(history);
  const dSinceLast = daysSince(lastIso);

  const avgDays = input.profile?.average_days_between_visits ?? null;
  const frequency = Number(input.profile?.appointment_frequency ?? 0) || 0;

  const loy = loyaltyStrength(input.loyalty ?? null);
  const eng = engagementLevel(historySize, completed);
  const rec = recurrenceLevel(avgDays, frequency);
  const inact = inactivityRisk(dSinceLast, avgDays);
  const churn = churnRisk(inact, noShowRate, loy);
  const recov = recoveryPriority(churn, historySize, loy);

  // Score composition (0..100):
  //   recurrence 30 | engagement 20 | loyalty 15 | freshness 20 | reliability 15
  const recurrenceScore =
    rec === "frequent" ? 30 : rec === "regular" ? 22 : rec === "occasional" ? 12 : 4;
  const engagementScore = eng === "high" ? 20 : eng === "medium" ? 12 : 4;
  const loyaltyScore = loy === "strong" ? 15 : loy === "moderate" ? 10 : loy === "weak" ? 5 : 0;
  const freshnessScore = inact === "low" ? 20 : inact === "medium" ? 12 : inact === "high" ? 6 : 0;
  const reliabilityScore = Math.round(15 * (1 - clamp(noShowRate, 0, 1)));

  const score = clamp(
    recurrenceScore + engagementScore + loyaltyScore + freshnessScore + reliabilityScore,
    0,
    100,
  );
  const band = bandFromScore(score);

  // Confidence grows with history size and presence of loyalty signals.
  const confidence = clamp(
    Math.min(1, historySize / 8) * 0.7 + (loy !== "none" ? 0.2 : 0) + (avgDays ? 0.1 : 0),
    0,
    1,
  );

  const out: RelationshipHealth = {
    version: "v1",
    relationship_score: score,
    relationship_band: band,
    loyalty_strength: loy,
    engagement_level: eng,
    recurrence_level: rec,
    inactivity_risk: inact,
    churn_risk: churn,
    recovery_priority: recov,
    recommendation: recommendation(band, churn, recov),
    days_since_last_visit: dSinceLast,
    history_size: historySize,
    confidence: Number(confidence.toFixed(2)),
    updated_at: new Date().toISOString(),
  };

  input.tracer?.emit("relationship_health_computed", {
    score: out.relationship_score,
    band: out.relationship_band,
    churn_risk: out.churn_risk,
    inactivity_risk: out.inactivity_risk,
    recovery_priority: out.recovery_priority,
    // opaque scope only — never PII
    shop_id: input.scope?.shop_id ?? null,
    thread_id: input.scope?.thread_id ?? null,
  });

  return out;
}
