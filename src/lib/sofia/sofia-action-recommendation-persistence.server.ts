// Sofia Relationship Engine — Action Recommendation Persistence (PR-038).
//
// Best-effort insert of internal advisory recommendations produced by
// `evaluateRelationshipActionPolicy` (PR-037) into
// `public.sofia_action_recommendations`.
//
// SAFETY CONTRACT (do not weaken without security review):
//  - NEVER persists PII (phone, name, email, message, prompt, token, secret,
//    free-text from customers). Only ids, enums, scores, booleans, timestamps.
//  - NEVER executes the recommendation. Pure historical/advisory record.
//  - NEVER throws. Never blocks Sofia.
//  - Writes use `supabaseAdmin` (service role); RLS restricts SELECT to
//    owners/staff/super_admin and forbids client writes.
//  - Gated by SOFIA_RELATIONSHIP_ACTION_PERSISTENCE_ENABLED (default OFF).

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type {
  RelationshipActionRecommendation,
  RelationshipActionType,
  RelationshipActionPriority,
} from "@/lib/sofia/sofia-relationship-action-policy.server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: string | null | undefined): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

const ACTION_TYPES: ReadonlySet<RelationshipActionType> = new Set<RelationshipActionType>([
  "recommend_return_contact",
  "recommend_manual_followup",
  "recommend_loyalty_invite",
  "recommend_vip_attention",
  "recommend_feedback_request",
  "recommend_membership_review",
  "recommend_no_action",
]);

const PRIORITIES: ReadonlySet<RelationshipActionPriority> = new Set<RelationshipActionPriority>([
  "low",
  "medium",
  "high",
  "critical",
]);

const CHURN_RISKS = new Set(["low", "medium", "high", "critical", "unknown"]);
const URGENCIES = new Set(["none", "low", "medium", "high", "critical"]);
const TIMINGS = new Set(["now", "today", "this_week", "later", "never"]);

/** Dedup window for identical shop/customer/action_type recommendations. */
const DEDUPE_WINDOW_MINUTES = 60;

function safeShortString(v: unknown, max = 64): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > max) return null;
  // Defensive: strip anything that looks like free-text PII vectors.
  if (/[@\s]/.test(s) && s.length > 32) return null;
  return s;
}

function clampNumber(v: unknown, min: number, max: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n * 100) / 100));
}

function safeThreadId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > 128) return null;
  if (!/^[A-Za-z0-9._:-]+$/.test(s)) return null;
  return s;
}

export interface PersistActionRecommendationInput {
  shopId: string;
  customerId: string | null;
  threadId?: string | null;
  recommendation: RelationshipActionRecommendation;
  source?: string;
  tracer?: SofiaTracer;
}

export interface PersistActionRecommendationResult {
  persisted: boolean;
  reason?: string;
}

export function isActionRecommendationPersistenceEnabled(): boolean {
  return lerAmbiente("SOFIA_RELATIONSHIP_ACTION_PERSISTENCE_ENABLED") === "true";
}

export async function persistActionRecommendation(
  input: PersistActionRecommendationInput,
): Promise<PersistActionRecommendationResult> {
  const tracer = input.tracer;
  const source =
    safeShortString(input.source ?? "sofia_relationship_engine") ?? "sofia_relationship_engine";
  const t0 = Date.now();

  tracer?.emit("action_recommendation_persistence_started", {
    shop_id: input.shopId,
    source,
    action_type: input.recommendation?.action_type ?? null,
    priority: input.recommendation?.priority ?? null,
    should_recommend: input.recommendation?.should_recommend ?? false,
  });

  if (!isActionRecommendationPersistenceEnabled()) {
    return { persisted: false, reason: "flag_off" };
  }
  if (!isUuid(input.shopId)) {
    tracer?.emit("action_recommendation_persistence_failed", {
      shop_id: input.shopId,
      source,
      reason: "invalid_scope",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, reason: "invalid_scope" };
  }

  const rec = input.recommendation;
  if (!rec || !rec.should_recommend) {
    // PR-038: only persist actionable recommendations by default.
    return { persisted: false, reason: "not_recommended" };
  }

  if (!ACTION_TYPES.has(rec.action_type)) {
    return { persisted: false, reason: "invalid_action_type" };
  }
  if (!PRIORITIES.has(rec.priority)) {
    return { persisted: false, reason: "invalid_priority" };
  }

  const customerId = isUuid(input.customerId) ? input.customerId : null;
  const threadId = safeThreadId(input.threadId ?? null);

  const churnRisk = CHURN_RISKS.has(String(rec.churn_risk)) ? String(rec.churn_risk) : null;
  const urgency = URGENCIES.has(String(rec.urgency)) ? String(rec.urgency) : null;
  const timing = TIMINGS.has(String(rec.suggested_timing)) ? String(rec.suggested_timing) : null;

  const row = {
    shop_id: input.shopId,
    customer_id: customerId,
    thread_id: threadId,
    action_type: rec.action_type,
    priority: rec.priority,
    confidence: clampNumber(rec.confidence, 0, 100),
    relationship_score:
      typeof rec.relationship_score === "number" && Number.isFinite(rec.relationship_score)
        ? clampNumber(rec.relationship_score, 0, 100)
        : null,
    churn_risk: churnRisk,
    urgency,
    recommendation_reason: safeShortString(rec.recommendation_reason, 96),
    suggested_timing: timing,
    expires_at: rec.expires_at ?? null,
    requires_human: Boolean(rec.requires_human),
    should_recommend: Boolean(rec.should_recommend),
    status: "recommended",
    source,
  };

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Best-effort dedupe — skip if an identical recommendation was recorded
    // for this shop/customer/action_type in the last DEDUPE_WINDOW_MINUTES.
    if (customerId) {
      const since = new Date(Date.now() - DEDUPE_WINDOW_MINUTES * 60_000).toISOString();
      const { data: existing } = await supabaseAdmin
        .from("sofia_action_recommendations")
        .select("id")
        .eq("shop_id", input.shopId)
        .eq("customer_id", customerId)
        .eq("action_type", rec.action_type)
        .gte("created_at", since)
        .limit(1)
        .maybeSingle();
      if (existing) {
        tracer?.emit("action_recommendation_persistence_finished", {
          shop_id: input.shopId,
          source,
          inserted: 0,
          dedup: true,
          duration_ms: Date.now() - t0,
        });
        return { persisted: false, reason: "dedup_window" };
      }
    }

    const { error } = await supabaseAdmin.from("sofia_action_recommendations").insert(row);
    const duration = Date.now() - t0;
    if (error) {
      tracer?.emit("action_recommendation_persistence_failed", {
        shop_id: input.shopId,
        source,
        reason: error.code ?? "db_error",
        duration_ms: duration,
      });
      return { persisted: false, reason: error.code ?? "db_error" };
    }
    tracer?.emit("action_recommendation_persistence_finished", {
      shop_id: input.shopId,
      source,
      inserted: 1,
      action_type: row.action_type,
      priority: row.priority,
      confidence: row.confidence,
      requires_human: row.requires_human,
      duration_ms: duration,
    });
    return { persisted: true };
  } catch (err) {
    tracer?.emit("action_recommendation_persistence_failed", {
      shop_id: input.shopId,
      source,
      reason: err instanceof Error ? err.name : "exception",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, reason: "exception" };
  }
}
