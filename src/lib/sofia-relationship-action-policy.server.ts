// Sofia Relationship Engine — Relationship Action Policy (PR-037).
//
// Pure advisory decision engine. Consumes already-computed insights and emits
// internal-only recommendations for the shop owner / team. NEVER executes,
// NEVER sends customer messages, NEVER creates campaigns or automations,
// NEVER alters Sofia prompts / tools / responses.
//
// Safety:
//   - Read-only: no DB writes, no new queries, no PII fields.
//   - All decisions are derived from inputs the caller already loaded
//     (Relationship Health, Return Predictor, Customer Profile, Opportunity
//     Engine, Conversation Quality).
//   - Trace emits technical fields only.

import type { SofiaTracer } from "@/lib/sofia-trace.server";

// ─────────────────────────────────────────────────────────────────────────────
// Action types
// ─────────────────────────────────────────────────────────────────────────────

export type RelationshipActionType =
  | "recommend_return_contact"
  | "recommend_manual_followup"
  | "recommend_loyalty_invite"
  | "recommend_vip_attention"
  | "recommend_feedback_request"
  | "recommend_membership_review"
  | "recommend_no_action";

export type RelationshipActionPriority = "low" | "medium" | "high" | "critical";
export type RelationshipActionTiming = "now" | "today" | "this_week" | "later" | "never";

export interface RelationshipActionRecommendation {
  action_type: RelationshipActionType;
  priority: RelationshipActionPriority;
  confidence: number; // 0..100
  relationship_score: number | null;
  churn_risk: "low" | "medium" | "high" | "critical" | "unknown";
  urgency: "none" | "low" | "medium" | "high" | "critical";
  recommendation_reason: string; // technical reason code, no PII
  suggested_timing: RelationshipActionTiming;
  expires_at: string | null;
  requires_human: boolean;
  should_recommend: boolean;
  generated_at: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Input contract (all optional — engine degrades gracefully)
// ─────────────────────────────────────────────────────────────────────────────

export interface RelationshipActionPolicyInput {
  relationship?: {
    score?: number | null;
    band?: "excellent" | "good" | "regular" | "attention" | "critical" | null;
    confidence?: number | null; // 0..100
    churn_risk?: "low" | "medium" | "high" | "critical" | null;
    inactivity_risk?: "low" | "medium" | "high" | "critical" | null;
    loyalty_strength?: "none" | "weak" | "moderate" | "strong" | null;
    engagement_level?: "low" | "medium" | "high" | null;
  };
  return_prediction?: {
    urgency?: "none" | "low" | "medium" | "high" | "critical" | null;
    overdue?: boolean;
    days_until_return?: number | null;
    confidence?: number | null; // 0..100
  };
  customer_profile?: {
    is_vip?: boolean;
    completeness?: number | null; // 0..100
    lifecycle?: "new" | "active" | "lapsing" | "lost" | null;
  };
  opportunity?: {
    score?: number | null; // 0..100
    type?: string | null;
  };
  conversation_quality?: {
    band?: "excellent" | "very_good" | "good" | "fair" | "poor" | null;
    score?: number | null;
  };
  // Safety signals — when ANY are true the engine suppresses execution.
  safety?: {
    human_handoff_active?: boolean;
    complaint_open?: boolean;
    cancellation_in_progress?: boolean;
    service_in_progress?: boolean;
    context_incomplete?: boolean;
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Policy constants
// ─────────────────────────────────────────────────────────────────────────────

export const RELATIONSHIP_ACTION_POLICY_CONFIDENCE_MIN = 55;
export const RELATIONSHIP_ACTION_POLICY_DEFAULT_TTL_MINUTES = 60 * 24 * 3; // 3 days

// ─────────────────────────────────────────────────────────────────────────────
// Engine
// ─────────────────────────────────────────────────────────────────────────────

function emptyRecommendation(
  reason: string,
  partial: Partial<RelationshipActionRecommendation> = {},
): RelationshipActionRecommendation {
  return {
    action_type: "recommend_no_action",
    priority: "low",
    confidence: 0,
    relationship_score: null,
    churn_risk: "unknown",
    urgency: "none",
    recommendation_reason: reason,
    suggested_timing: "never",
    expires_at: null,
    requires_human: false,
    should_recommend: false,
    generated_at: new Date().toISOString(),
    ...partial,
  };
}

function detectSuppression(input: RelationshipActionPolicyInput): string | null {
  const s = input.safety ?? {};
  if (s.human_handoff_active) return "human_handoff_active";
  if (s.complaint_open) return "complaint_open";
  if (s.cancellation_in_progress) return "cancellation_in_progress";
  if (s.service_in_progress) return "service_in_progress";
  if (s.context_incomplete) return "context_incomplete";
  const rel = input.relationship;
  // Critical relationship without a clear human owner: never auto-recommend.
  if (rel?.band === "critical" && (rel?.confidence ?? 0) < 70) {
    return "critical_relationship_requires_human";
  }
  return null;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function evaluateRelationshipActionPolicy(
  input: RelationshipActionPolicyInput,
  tracer?: SofiaTracer,
): RelationshipActionRecommendation {
  tracer?.emit("relationship_action_policy_evaluated", {
    has_relationship: Boolean(input.relationship),
    has_prediction: Boolean(input.return_prediction),
    has_profile: Boolean(input.customer_profile),
    has_opportunity: Boolean(input.opportunity),
    has_quality: Boolean(input.conversation_quality),
  });

  const suppression = detectSuppression(input);
  if (suppression) {
    const rec = emptyRecommendation(suppression, { requires_human: true });
    tracer?.emit("relationship_action_suppressed", {
      action_type: rec.action_type,
      reason_code: suppression,
      requires_human: true,
    });
    return rec;
  }

  const rel = input.relationship ?? {};
  const pred = input.return_prediction ?? {};
  const prof = input.customer_profile ?? {};
  const opp = input.opportunity ?? {};

  const confidenceRel = Number(rel.confidence ?? 0);
  const confidencePred = Number(pred.confidence ?? 0);
  const confidence = clamp(
    Math.round((confidenceRel + confidencePred) / (confidenceRel && confidencePred ? 2 : 1)) || 0,
    0,
    100,
  );

  if (confidence < RELATIONSHIP_ACTION_POLICY_CONFIDENCE_MIN) {
    const rec = emptyRecommendation("low_confidence", {
      confidence,
      relationship_score: rel.score ?? null,
    });
    tracer?.emit("relationship_action_suppressed", {
      action_type: rec.action_type,
      reason_code: "low_confidence",
      confidence,
      requires_human: false,
    });
    return rec;
  }

  // Decide action_type via prioritized rules (highest urgency wins).
  let actionType: RelationshipActionType = "recommend_no_action";
  let priority: RelationshipActionPriority = "low";
  let timing: RelationshipActionTiming = "later";
  let reason = "no_trigger_matched";
  let requiresHuman = false;

  const urgency = (pred.urgency ?? "none") as RelationshipActionRecommendation["urgency"];
  const churn = (rel.churn_risk ?? "low") as RelationshipActionRecommendation["churn_risk"];

  if (churn === "critical" || rel.band === "critical") {
    actionType = "recommend_manual_followup";
    priority = "critical";
    timing = "now";
    reason = "critical_churn_or_band";
    requiresHuman = true;
  } else if (pred.overdue || urgency === "critical" || urgency === "high") {
    actionType = "recommend_return_contact";
    priority = urgency === "critical" ? "critical" : "high";
    timing = urgency === "critical" ? "now" : "today";
    reason = pred.overdue ? "return_overdue" : `return_urgency_${urgency}`;
  } else if (prof.is_vip && rel.band !== "excellent") {
    actionType = "recommend_vip_attention";
    priority = "high";
    timing = "this_week";
    reason = "vip_relationship_below_excellent";
    requiresHuman = true;
  } else if (
    rel.loyalty_strength === "strong" &&
    (rel.band === "excellent" || rel.band === "good")
  ) {
    actionType = "recommend_membership_review";
    priority = "medium";
    timing = "this_week";
    reason = "strong_loyalty_review";
  } else if (
    (rel.loyalty_strength === "none" || rel.loyalty_strength === "weak") &&
    rel.engagement_level === "high"
  ) {
    actionType = "recommend_loyalty_invite";
    priority = "medium";
    timing = "this_week";
    reason = "engaged_without_loyalty";
  } else if ((opp.score ?? 0) >= 60) {
    actionType = "recommend_feedback_request";
    priority = "medium";
    timing = "this_week";
    reason = "opportunity_score_high";
  } else if (urgency === "medium" || urgency === "low") {
    actionType = "recommend_return_contact";
    priority = "low";
    timing = "this_week";
    reason = `return_urgency_${urgency}`;
  }

  const shouldRecommend = actionType !== "recommend_no_action";
  const expiresAt = shouldRecommend
    ? new Date(Date.now() + RELATIONSHIP_ACTION_POLICY_DEFAULT_TTL_MINUTES * 60_000).toISOString()
    : null;

  const recommendation: RelationshipActionRecommendation = {
    action_type: actionType,
    priority,
    confidence,
    relationship_score: rel.score ?? null,
    churn_risk: churn,
    urgency,
    recommendation_reason: reason,
    suggested_timing: timing,
    expires_at: expiresAt,
    requires_human: requiresHuman,
    should_recommend: shouldRecommend,
    generated_at: new Date().toISOString(),
  };

  if (shouldRecommend) {
    tracer?.emit("relationship_action_recommended", {
      action_type: recommendation.action_type,
      priority: recommendation.priority,
      confidence: recommendation.confidence,
      reason_code: recommendation.recommendation_reason,
      requires_human: recommendation.requires_human,
    });
  } else {
    tracer?.emit("relationship_action_suppressed", {
      action_type: recommendation.action_type,
      reason_code: recommendation.recommendation_reason,
      requires_human: recommendation.requires_human,
    });
  }

  return recommendation;
}
