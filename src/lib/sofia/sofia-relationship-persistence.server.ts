// Sofia Relationship Engine — Persistence (PR-030).
//
// Best-effort upsert of relationship health snapshots into
// `public.sofia_relationship_health`. Mirrors the safety contract of
// sales-hint-persistence.
//
// SAFETY CONTRACT (do not weaken without security review):
//  - NEVER persists PII (phone, name, email, message, prompt, token, secret).
//  - NEVER throws. Never blocks the Sofia response.
//  - Writes use `supabaseAdmin` (service role); RLS restricts SELECT to
//    owners/staff/super_admin and forbids client writes.
//  - Gated by SOFIA_RELATIONSHIP_PERSISTENCE_ENABLED (default OFF).

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type {
  RelationshipHealth,
  RelationshipBand,
  RiskLevel,
  LoyaltyStrength,
  EngagementLevel,
  RecurrenceLevel,
  RelationshipRecommendation,
} from "@/lib/sofia/sofia-relationship-engine.server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: string | null | undefined): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

const BANDS: ReadonlySet<RelationshipBand> = new Set<RelationshipBand>([
  "excellent",
  "good",
  "regular",
  "attention",
  "critical",
]);
const RISKS: ReadonlySet<RiskLevel> = new Set<RiskLevel>(["low", "medium", "high", "critical"]);
const LOYALTY: ReadonlySet<LoyaltyStrength> = new Set<LoyaltyStrength>([
  "none",
  "weak",
  "moderate",
  "strong",
]);
const ENGAGEMENT: ReadonlySet<EngagementLevel> = new Set<EngagementLevel>([
  "low",
  "medium",
  "high",
]);
const RECURRENCE: ReadonlySet<RecurrenceLevel> = new Set<RecurrenceLevel>([
  "sporadic",
  "occasional",
  "regular",
  "frequent",
]);
const RECOMMENDATIONS: ReadonlySet<RelationshipRecommendation> =
  new Set<RelationshipRecommendation>(["maintain", "nurture", "reactivate", "recover", "monitor"]);

function clampScore(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}
function clampConfidencePercent(v: number | null | undefined): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  // Engine stores 0..1; DB stores 0..100.
  const pct = v <= 1 ? v * 100 : v;
  return Math.max(0, Math.min(100, pct));
}
function safeShortString(v: unknown, max = 64): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > max) return null;
  return s;
}

export interface PersistRelationshipHealthInput {
  shopId: string;
  customerId: string;
  health: RelationshipHealth;
  source?: string;
  tracer?: SofiaTracer;
}

export interface PersistRelationshipHealthResult {
  persisted: boolean;
  inserted: number;
  updated: number;
  reason?: string;
}

export function isRelationshipPersistenceEnabled(): boolean {
  return lerAmbiente("SOFIA_RELATIONSHIP_PERSISTENCE_ENABLED") === "true";
}

export async function persistRelationshipHealth(
  input: PersistRelationshipHealthInput,
): Promise<PersistRelationshipHealthResult> {
  const tracer = input.tracer;
  const source =
    safeShortString(input.source ?? "sofia_relationship_engine") ?? "sofia_relationship_engine";
  const t0 = Date.now();

  tracer?.emit("relationship_health_persistence_started", {
    shop_id: input.shopId,
    source,
  });

  if (!isRelationshipPersistenceEnabled()) {
    return { persisted: false, inserted: 0, updated: 0, reason: "flag_off" };
  }
  if (!isUuid(input.shopId) || !isUuid(input.customerId)) {
    tracer?.emit("relationship_health_persistence_failed", {
      shop_id: input.shopId,
      source,
      reason: "invalid_scope",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, inserted: 0, updated: 0, reason: "invalid_scope" };
  }
  if (!BANDS.has(input.health.relationship_band)) {
    return { persisted: false, inserted: 0, updated: 0, reason: "invalid_band" };
  }

  const h = input.health;
  const row = {
    shop_id: input.shopId,
    customer_id: input.customerId,
    relationship_score: clampScore(h.relationship_score),
    relationship_band: h.relationship_band,
    loyalty_strength: LOYALTY.has(h.loyalty_strength) ? h.loyalty_strength : null,
    engagement_level: ENGAGEMENT.has(h.engagement_level) ? h.engagement_level : null,
    recurrence_level: RECURRENCE.has(h.recurrence_level) ? h.recurrence_level : null,
    inactivity_risk: RISKS.has(h.inactivity_risk) ? h.inactivity_risk : null,
    churn_risk: RISKS.has(h.churn_risk) ? h.churn_risk : null,
    recovery_priority: RISKS.has(h.recovery_priority) ? h.recovery_priority : null,
    recommendation: RECOMMENDATIONS.has(h.recommendation) ? h.recommendation : null,
    confidence: clampConfidencePercent(h.confidence),
    source,
    updated_at: new Date().toISOString(),
  };

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Detect whether the row already exists so we can report inserted/updated counts.
    const { data: existing } = await supabaseAdmin
      .from("sofia_relationship_health")
      .select("id")
      .eq("shop_id", input.shopId)
      .eq("customer_id", input.customerId)
      .maybeSingle();

    const { error } = await supabaseAdmin
      .from("sofia_relationship_health")
      .upsert(row, { onConflict: "shop_id,customer_id" });

    const duration = Date.now() - t0;
    if (error) {
      tracer?.emit("relationship_health_persistence_failed", {
        shop_id: input.shopId,
        source,
        reason: error.code ?? "db_error",
        duration_ms: duration,
      });
      return {
        persisted: false,
        inserted: 0,
        updated: 0,
        reason: error.code ?? "db_error",
      };
    }

    const inserted = existing ? 0 : 1;
    const updated = existing ? 1 : 0;
    tracer?.emit("relationship_health_persistence_finished", {
      shop_id: input.shopId,
      source,
      success: true,
      inserted,
      updated,
      duration_ms: duration,
    });
    return { persisted: true, inserted, updated };
  } catch (err) {
    tracer?.emit("relationship_health_persistence_failed", {
      shop_id: input.shopId,
      source,
      reason: err instanceof Error ? err.name : "exception",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, inserted: 0, updated: 0, reason: "exception" };
  }
}
