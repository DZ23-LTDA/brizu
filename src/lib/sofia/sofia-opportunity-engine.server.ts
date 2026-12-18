// Sofia Sales Engine — Opportunity Detection Engine (PR-024)
//
// Detects commercial opportunities from data ALREADY loaded by the cognitive
// pipeline. Pure, side-effect-free, observable-only.
//
// SAFETY CONTRACT (do not weaken without security review):
//  - Does NOT sell, recommend, or promote anything automatically.
//  - Does NOT mutate Sofia behavior, prompts, tools, decisions, or responses.
//  - Does NOT issue queries. Consumes already-loaded inputs only.
//  - Never reads/logs PII: phone, name, email, message, prompt, token, secret.
//  - All outputs are advisory metadata for future engines / dashboards.
//
// References:
//  - docs/SOFIA_SALES_ENGINE.md (§ PR-024 Opportunity Engine)
//  - src/lib/sofia/sofia-customer-profile.server.ts (profile contract)

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import type {
  SofiaCustomerProfile,
  RecommendationProfile,
  CustomerType,
} from "@/lib/sofia/sofia-customer-profile.server";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type OpportunityType =
  | "beard_combo"
  | "premium_upgrade"
  | "haircut_frequency"
  | "loyalty_invitation"
  | "membership_candidate"
  | "product_offer"
  | "inactive_return"
  | "vip_upgrade"
  | "birthday"
  | "unknown";

export type OpportunityPriority = "low" | "medium" | "high" | "critical";

export type OpportunityBand = "ignore" | "low" | "medium" | "high" | "very_high";

/** Opportunity score in 0..100. */
export type OpportunityScore = number;

export type OpportunitySource =
  | "customer_profile"
  | "briefing"
  | "conversation_state"
  | "journey"
  | "intent"
  | "turn_cache";

export interface SofiaOpportunity {
  opportunity_type: OpportunityType;
  /** Detector confidence, 0..1. */
  confidence: number;
  priority: OpportunityPriority;
  /** Short advisory string. Generic, no PII, no copywriting. */
  recommendation: string;
  /** Which inputs contributed to the detection. Never PII. */
  detected_from: OpportunitySource[];
  /** Stable machine code for analytics (e.g. "no_beard_history"). */
  reason_code: string;
  /** Composite score in 0..100. */
  score: OpportunityScore;
  created_at: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Inputs
// ─────────────────────────────────────────────────────────────────────────────

export interface OpportunityDetectionContext {
  shop_id?: string | null;
  thread_id?: string | null;
  intent?: string | null;
  journey_stage?: string | null;
  conversation_state?: string | null;
  /** Days until next known birthday for the customer, if available (no PII). */
  days_until_birthday?: number | null;
  /** Days since last completed visit; null when unknown. */
  days_since_last_visit?: number | null;
  /** True when briefing reported active products/upsell catalog. */
  has_product_catalog?: boolean | null;
  /** True when shop offers a loyalty program. */
  has_loyalty_program?: boolean | null;
  /** True when shop offers a membership/recurring plan. */
  has_membership_program?: boolean | null;
}

export interface DetectOpportunitiesInput {
  profile: SofiaCustomerProfile;
  context?: OpportunityDetectionContext;
  tracer?: SofiaTracer;
  /** Max opportunities to return after scoring (default 5). */
  limit?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Scoring
// ─────────────────────────────────────────────────────────────────────────────

export function bandForScore(score: OpportunityScore): OpportunityBand {
  if (score >= 90) return "very_high";
  if (score >= 70) return "high";
  if (score >= 50) return "medium";
  if (score >= 30) return "low";
  return "ignore";
}

function priorityForScore(score: OpportunityScore): OpportunityPriority {
  if (score >= 90) return "critical";
  if (score >= 70) return "high";
  if (score >= 50) return "medium";
  return "low";
}

interface ScoreWeights {
  base: number; // 0..100 — opportunity-specific base attractiveness
  confidence: number; // multiplier 0..1
  profileFit: number; // 0..20 — how well profile matches
  journeyFit: number; // 0..15 — how aligned with current journey stage
  intentFit: number; // 0..10 — how aligned with current intent
  contextBoost: number; // 0..10 — extra contextual boost (e.g. birthday near)
}

function composeScore(w: ScoreWeights): OpportunityScore {
  const raw =
    w.base * Math.max(0, Math.min(1, w.confidence)) +
    w.profileFit +
    w.journeyFit +
    w.intentFit +
    w.contextBoost;
  const clamped = Math.max(0, Math.min(100, raw));
  return Math.round(clamped);
}

// ─────────────────────────────────────────────────────────────────────────────
// Detectors (pure, no I/O, no PII)
// ─────────────────────────────────────────────────────────────────────────────

const ADVISORY_PREFIX = "Opportunity (advisory, do not act): ";

type Detector = (input: DetectOpportunitiesInput) => SofiaOpportunity | null;

function nowIso(): string {
  return new Date().toISOString();
}

function journeyFit(stage: string | null | undefined, target: ReadonlyArray<string>): number {
  if (!stage) return 0;
  return target.includes(stage) ? 15 : 0;
}

function intentFit(intent: string | null | undefined, target: ReadonlyArray<string>): number {
  if (!intent) return 0;
  return target.includes(intent) ? 10 : 0;
}

function profileMatchesRecommendation(
  rec: RecommendationProfile,
  target: ReadonlyArray<RecommendationProfile>,
): number {
  return target.includes(rec) ? 20 : 0;
}

function detectBeardCombo({
  profile,
  context,
  tracer: _t,
}: DetectOpportunitiesInput): SofiaOpportunity | null {
  if (profile.recommendation_profile === "beard") return null;
  if (profile.recommendation_profile !== "haircut_only") return null;
  const score = composeScore({
    base: 55,
    confidence: profile.confidence,
    profileFit: 10,
    journeyFit: journeyFit(context?.journey_stage, ["service_selection", "booking"]),
    intentFit: intentFit(context?.intent, ["book_appointment", "service_inquiry"]),
    contextBoost: 0,
  });
  if (score < 30) return null;
  return {
    opportunity_type: "beard_combo",
    confidence: profile.confidence,
    priority: priorityForScore(score),
    recommendation:
      ADVISORY_PREFIX + "customer historically books haircut only; beard combo may fit.",
    detected_from: ["customer_profile"],
    reason_code: "no_beard_history_haircut_only",
    score,
    created_at: nowIso(),
  };
}

function detectPremiumUpgrade({
  profile,
  context,
}: DetectOpportunitiesInput): SofiaOpportunity | null {
  if (profile.sales_profile !== "premium" && profile.estimated_ltv_band !== "high") return null;
  if (profile.recommendation_profile === "premium_services") return null;
  const score = composeScore({
    base: 60,
    confidence: profile.confidence,
    profileFit: profileMatchesRecommendation(profile.recommendation_profile, [
      "combo",
      "haircut_only",
    ]),
    journeyFit: journeyFit(context?.journey_stage, ["service_selection"]),
    intentFit: intentFit(context?.intent, ["service_inquiry", "book_appointment"]),
    contextBoost: 0,
  });
  if (score < 30) return null;
  return {
    opportunity_type: "premium_upgrade",
    confidence: profile.confidence,
    priority: priorityForScore(score),
    recommendation: ADVISORY_PREFIX + "premium-leaning profile without premium history.",
    detected_from: ["customer_profile"],
    reason_code: "premium_leaning_no_premium_history",
    score,
    created_at: nowIso(),
  };
}

function detectHaircutFrequency({
  profile,
  context,
}: DetectOpportunitiesInput): SofiaOpportunity | null {
  const days = profile.average_days_between_visits;
  if (days == null || days < 35) return null;
  if (profile.customer_type === "new" || profile.customer_type === "inactive") return null;
  const score = composeScore({
    base: 45 + Math.min(20, Math.max(0, days - 35) / 2),
    confidence: profile.confidence,
    profileFit: 5,
    journeyFit: journeyFit(context?.journey_stage, ["awareness", "service_selection"]),
    intentFit: intentFit(context?.intent, ["book_appointment"]),
    contextBoost: 0,
  });
  if (score < 30) return null;
  return {
    opportunity_type: "haircut_frequency",
    confidence: profile.confidence,
    priority: priorityForScore(score),
    recommendation: ADVISORY_PREFIX + "visit cadence above typical 30-day window.",
    detected_from: ["customer_profile"],
    reason_code: "long_interval_between_visits",
    score,
    created_at: nowIso(),
  };
}

function detectLoyaltyInvitation({
  profile,
  context,
}: DetectOpportunitiesInput): SofiaOpportunity | null {
  if (context?.has_loyalty_program === false) return null;
  if (profile.loyalty_member) return null;
  if (profile.customer_type === "new") return null;
  const score = composeScore({
    base: 50,
    confidence: profile.confidence,
    profileFit: profile.customer_type === "loyal" || profile.customer_type === "returning" ? 15 : 5,
    journeyFit: journeyFit(context?.journey_stage, ["post_booking", "service_selection"]),
    intentFit: 0,
    contextBoost: 0,
  });
  if (score < 30) return null;
  return {
    opportunity_type: "loyalty_invitation",
    confidence: profile.confidence,
    priority: priorityForScore(score),
    recommendation: ADVISORY_PREFIX + "returning customer not enrolled in loyalty program.",
    detected_from: ["customer_profile", "briefing"],
    reason_code: "returning_not_in_loyalty",
    score,
    created_at: nowIso(),
  };
}

function detectMembershipCandidate({
  profile,
  context,
}: DetectOpportunitiesInput): SofiaOpportunity | null {
  if (context?.has_membership_program === false) return null;
  const eligible: CustomerType[] = ["loyal", "vip_candidate", "vip"];
  if (!eligible.includes(profile.customer_type)) return null;
  const score = composeScore({
    base: 55,
    confidence: profile.confidence,
    profileFit:
      profile.estimated_ltv_band === "high" || profile.estimated_ltv_band === "elite" ? 20 : 8,
    journeyFit: journeyFit(context?.journey_stage, ["post_booking"]),
    intentFit: 0,
    contextBoost: 0,
  });
  if (score < 30) return null;
  return {
    opportunity_type: "membership_candidate",
    confidence: profile.confidence,
    priority: priorityForScore(score),
    recommendation: ADVISORY_PREFIX + "high-LTV loyal customer fits recurring plan.",
    detected_from: ["customer_profile", "briefing"],
    reason_code: "high_ltv_loyal",
    score,
    created_at: nowIso(),
  };
}

function detectProductOffer({
  profile,
  context,
}: DetectOpportunitiesInput): SofiaOpportunity | null {
  if (context?.has_product_catalog !== true) return null;
  if (profile.recommendation_profile === "products") return null;
  const score = composeScore({
    base: 35,
    confidence: profile.confidence,
    profileFit: profile.sales_profile === "premium" ? 15 : 5,
    journeyFit: journeyFit(context?.journey_stage, ["post_booking"]),
    intentFit: 0,
    contextBoost: 0,
  });
  if (score < 30) return null;
  return {
    opportunity_type: "product_offer",
    confidence: profile.confidence,
    priority: priorityForScore(score),
    recommendation: ADVISORY_PREFIX + "shop sells products; profile has no product history.",
    detected_from: ["customer_profile", "briefing"],
    reason_code: "catalog_available_no_history",
    score,
    created_at: nowIso(),
  };
}

function detectInactiveReturn({
  profile,
  context,
}: DetectOpportunitiesInput): SofiaOpportunity | null {
  if (profile.customer_type !== "inactive") return null;
  const days = context?.days_since_last_visit ?? null;
  const score = composeScore({
    base: 65,
    confidence: profile.confidence,
    profileFit: 10,
    journeyFit: journeyFit(context?.journey_stage, ["awareness", "service_selection"]),
    intentFit: intentFit(context?.intent, ["book_appointment", "service_inquiry"]),
    contextBoost: days != null && days > 365 ? 10 : 0,
  });
  if (score < 30) return null;
  return {
    opportunity_type: "inactive_return",
    confidence: profile.confidence,
    priority: priorityForScore(score),
    recommendation: ADVISORY_PREFIX + "inactive customer engaging again.",
    detected_from: ["customer_profile", "journey"],
    reason_code: "inactive_engaging_again",
    score,
    created_at: nowIso(),
  };
}

function detectVipUpgrade({ profile, context }: DetectOpportunitiesInput): SofiaOpportunity | null {
  if (profile.customer_type !== "vip_candidate") return null;
  const score = composeScore({
    base: 70,
    confidence: profile.confidence,
    profileFit: profile.estimated_ltv_band === "high" ? 15 : 5,
    journeyFit: journeyFit(context?.journey_stage, ["post_booking", "service_selection"]),
    intentFit: 0,
    contextBoost: 0,
  });
  if (score < 30) return null;
  return {
    opportunity_type: "vip_upgrade",
    confidence: profile.confidence,
    priority: priorityForScore(score),
    recommendation: ADVISORY_PREFIX + "candidate eligible for VIP tier.",
    detected_from: ["customer_profile"],
    reason_code: "vip_candidate_eligible",
    score,
    created_at: nowIso(),
  };
}

function detectBirthday({ profile, context }: DetectOpportunitiesInput): SofiaOpportunity | null {
  const days = context?.days_until_birthday;
  if (days == null || days < 0 || days > 14) return null;
  const score = composeScore({
    base: 60,
    confidence: profile.confidence,
    profileFit: 5,
    journeyFit: 0,
    intentFit: 0,
    contextBoost: days <= 3 ? 10 : 5,
  });
  if (score < 30) return null;
  return {
    opportunity_type: "birthday",
    confidence: profile.confidence,
    priority: priorityForScore(score),
    recommendation: ADVISORY_PREFIX + "birthday within 14 days.",
    detected_from: ["customer_profile", "briefing"],
    reason_code: "birthday_window",
    score,
    created_at: nowIso(),
  };
}

const DETECTORS: ReadonlyArray<Detector> = [
  detectBeardCombo,
  detectPremiumUpgrade,
  detectHaircutFrequency,
  detectLoyaltyInvitation,
  detectMembershipCandidate,
  detectProductOffer,
  detectInactiveReturn,
  detectVipUpgrade,
  detectBirthday,
];

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

export interface DetectOpportunitiesResult {
  opportunities: SofiaOpportunity[];
  /** Total detectors run. */
  detectors_run: number;
  /** Detectors that produced an opportunity (pre-limit). */
  detectors_matched: number;
}

/**
 * Detect commercial opportunities from already-loaded inputs.
 * Pure function — no I/O, no side effects beyond optional tracer emissions.
 */
export function detectSofiaOpportunities(
  input: DetectOpportunitiesInput,
): DetectOpportunitiesResult {
  const limit = Math.max(1, Math.min(20, input.limit ?? 5));
  const matched: SofiaOpportunity[] = [];

  for (const detector of DETECTORS) {
    let result: SofiaOpportunity | null = null;
    try {
      result = detector(input);
    } catch {
      result = null; // detectors must never break the request
    }
    if (result && result.score >= 30) matched.push(result);
  }

  matched.sort((a, b) => b.score - a.score);
  const opportunities = matched.slice(0, limit);

  // Trace ONLY classification metadata — never PII.
  for (const opp of opportunities) {
    input.tracer?.emit("opportunity_detected", {
      shop_id: input.context?.shop_id ?? null,
      thread_id: input.context?.thread_id ?? null,
      opportunity_type: opp.opportunity_type,
      score: opp.score,
      confidence: opp.confidence,
      priority: opp.priority,
      detected_from: opp.detected_from,
      reason_code: opp.reason_code,
      band: bandForScore(opp.score),
    });
  }

  return {
    opportunities,
    detectors_run: DETECTORS.length,
    detectors_matched: matched.length,
  };
}
