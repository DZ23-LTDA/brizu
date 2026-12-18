// Sofia Sales Engine — Opportunity Persistence (PR-025)
//
// Best-effort insert of detected opportunities into `public.sofia_opportunities`.
// Safe to call from the Sofia request pipeline: never throws, never blocks,
// never persists PII.
//
// SAFETY CONTRACT (do not weaken without security review):
//  - Only persists derived/observable classifications.
//  - Never persists phone, name, email, messages, prompts, tokens, secrets.
//  - Writes use `supabaseAdmin` (service role); RLS allows only owners/staff
//    + super_admin to read the resulting rows.

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import {
  bandForScore,
  type OpportunityBand,
  type OpportunityPriority,
  type OpportunityType,
  type SofiaOpportunity,
} from "@/lib/sofia/sofia-opportunity-engine.server";

const OPPORTUNITY_TYPES: ReadonlySet<OpportunityType> = new Set([
  "beard_combo",
  "premium_upgrade",
  "haircut_frequency",
  "loyalty_invitation",
  "membership_candidate",
  "product_offer",
  "inactive_return",
  "vip_upgrade",
  "birthday",
  "unknown",
]);

const BANDS: ReadonlySet<OpportunityBand> = new Set([
  "ignore",
  "low",
  "medium",
  "high",
  "very_high",
]);

const PRIORITIES: ReadonlySet<OpportunityPriority> = new Set(["low", "medium", "high", "critical"]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: string | null | undefined): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function clampScore(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

function pickEnum<T extends string>(set: ReadonlySet<T>, value: unknown): T | null {
  return typeof value === "string" && set.has(value as T) ? (value as T) : null;
}

export interface PersistOpportunitiesInput {
  shopId: string;
  customerId?: string | null;
  threadId?: string | null;
  opportunities: SofiaOpportunity[];
  tracer?: SofiaTracer;
  source?: string;
}

export interface PersistOpportunitiesResult {
  persisted: boolean;
  count: number;
  reason?: string;
}

/**
 * Best-effort insert. NEVER throws. Deduplicates within the same call by
 * `(opportunity_type, reason_code)` so a single turn cannot flood the table.
 */
export async function persistSofiaOpportunities(
  input: PersistOpportunitiesInput,
): Promise<PersistOpportunitiesResult> {
  const { shopId, opportunities, tracer } = input;
  const source = input.source ?? "sofia_sales_engine";
  const customerId = isUuid(input.customerId) ? input.customerId : null;
  const threadId =
    typeof input.threadId === "string" && input.threadId.length > 0 && input.threadId.length <= 128
      ? input.threadId
      : null;

  const t0 = Date.now();
  tracer?.emit("opportunity_persistence_started", {
    shop_id: shopId,
    source,
    count: opportunities.length,
  });

  if (!isUuid(shopId)) {
    tracer?.emit("opportunity_persistence_failed", {
      shop_id: shopId,
      source,
      success: false,
      duration_ms: Date.now() - t0,
      reason: "invalid_scope",
    });
    return { persisted: false, count: 0, reason: "invalid_scope" };
  }

  if (!opportunities.length) {
    tracer?.emit("opportunity_persistence_finished", {
      shop_id: shopId,
      source,
      success: true,
      duration_ms: Date.now() - t0,
      count: 0,
    });
    return { persisted: true, count: 0 };
  }

  // Dedup within this turn by (type, reason_code)
  const seen = new Set<string>();
  const rows: Array<Record<string, unknown>> = [];
  for (const opp of opportunities) {
    const type = pickEnum(OPPORTUNITY_TYPES, opp.opportunity_type);
    if (!type) continue;
    const band = pickEnum(BANDS, bandForScore(opp.score));
    if (!band) continue;
    const priority = pickEnum(PRIORITIES, opp.priority);
    const reasonCode =
      typeof opp.reason_code === "string" && opp.reason_code.length <= 128 ? opp.reason_code : null;
    const dedupKey = `${type}::${reasonCode ?? ""}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const detectedFrom = Array.isArray(opp.detected_from)
      ? (opp.detected_from.filter((s) => typeof s === "string") as string[]).slice(0, 16)
      : [];

    rows.push({
      shop_id: shopId,
      customer_id: customerId,
      thread_id: threadId,
      opportunity_type: type,
      confidence: clamp01(opp.confidence),
      priority,
      score: clampScore(opp.score),
      band,
      detected_from: detectedFrom,
      reason_code: reasonCode,
      source,
      status: "detected",
    });
  }

  if (!rows.length) {
    tracer?.emit("opportunity_persistence_finished", {
      shop_id: shopId,
      source,
      success: true,
      duration_ms: Date.now() - t0,
      count: 0,
    });
    return { persisted: true, count: 0 };
  }

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("sofia_opportunities").insert(rows as never);

    const duration = Date.now() - t0;
    if (error) {
      tracer?.emit("opportunity_persistence_failed", {
        shop_id: shopId,
        source,
        success: false,
        duration_ms: duration,
        reason: error.code ?? "db_error",
        count: rows.length,
      });
      return { persisted: false, count: 0, reason: error.code ?? "db_error" };
    }

    tracer?.emit("opportunity_persistence_finished", {
      shop_id: shopId,
      source,
      success: true,
      duration_ms: duration,
      count: rows.length,
    });
    return { persisted: true, count: rows.length };
  } catch (err) {
    tracer?.emit("opportunity_persistence_failed", {
      shop_id: shopId,
      source,
      success: false,
      duration_ms: Date.now() - t0,
      reason: err instanceof Error ? err.name : "exception",
      count: rows.length,
    });
    return { persisted: false, count: 0, reason: "exception" };
  }
}

export function isOpportunityEngineEnabled(): boolean {
  return lerAmbiente("SOFIA_OPPORTUNITY_ENGINE_ENABLED") === "true";
}
