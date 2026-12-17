// Sofia Sales Engine — Sales Hint Persistence & Closed-loop (PR-027)
//
// Best-effort insert of sales hint events into `public.sales_hint_events`,
// plus conservative lifecycle transitions on `public.sofia_opportunities`
// (detected → converted/ignored/expired) via the `mark_opportunity_status`
// SECURITY DEFINER helper.
//
// SAFETY CONTRACT (do not weaken without security review):
//  - NEVER persists PII (phone, name, email, message, prompt, token, secret,
//    customer free-text). Only enums, ids, scores, booleans.
//  - NEVER throws. Never blocks the Sofia response.
//  - Writes use `supabaseAdmin` (service role); RLS on the table restricts
//    SELECT to owners/staff/super_admin.
//  - Closed-loop is conservative: only marks `converted` when we have a
//    matching booking signal in the same thread/customer within a short
//    window AND the opportunity type is compatible with booking-like flows.

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type {
  OpportunityType,
  SofiaOpportunity,
} from "@/lib/sofia/sofia-opportunity-engine.server";
import type { SofiaHintMoment, SofiaSalesHint } from "@/lib/sofia/sofia-sales-hints.server";

// ─────────────────────────────────────────────────────────────────────────────
// Constants & validation
// ─────────────────────────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(v: string | null | undefined): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

const OPPORTUNITY_TYPES: ReadonlySet<OpportunityType> = new Set<OpportunityType>([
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

const MOMENTS: ReadonlySet<SofiaHintMoment> = new Set<SofiaHintMoment>([
  "now",
  "after_booking",
  "post_service",
  "later",
  "never",
]);

const EVENT_NAMES = new Set<SalesHintEventName>([
  "sales_hint_generated",
  "sales_hint_applied",
  "sales_hint_skipped",
]);

/** Conservative whitelist of types where a same-thread booking is a strong
 *  signal of "this hint helped convert". Other types stay in `detected`. */
const BOOKING_CONVERTIBLE_TYPES: ReadonlySet<OpportunityType> = new Set<OpportunityType>([
  "beard_combo",
  "premium_upgrade",
  "membership_candidate",
  "haircut_frequency",
  "inactive_return",
]);

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}
function clampScore(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}
function safeShortString(v: unknown, max = 64): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > max) return null;
  return s;
}

// ─────────────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────────────

export type SalesHintEventName =
  | "sales_hint_generated"
  | "sales_hint_applied"
  | "sales_hint_skipped";

export interface PersistSalesHintEventInput {
  shopId: string;
  customerId?: string | null;
  threadId?: string | null;
  opportunityId?: string | null;
  eventName: SalesHintEventName;
  hint: SofiaSalesHint;
  applied: boolean;
  skippedReason?: string | null;
  source?: string;
  tracer?: SofiaTracer;
}

export interface PersistSalesHintEventResult {
  persisted: boolean;
  reason?: string;
}

function isSalesHintPersistenceEnabled(): boolean {
  // Mirrors the surface flag — persistence only runs when hints run.
  return lerAmbiente("SOFIA_SALES_HINTS_ENABLED") === "true";
}

// ─────────────────────────────────────────────────────────────────────────────
// Persistence
// ─────────────────────────────────────────────────────────────────────────────

async function persistSalesHintEvent(
  input: PersistSalesHintEventInput,
): Promise<PersistSalesHintEventResult> {
  const tracer = input.tracer;
  const source = safeShortString(input.source ?? "sofia_sales_engine") ?? "sofia_sales_engine";
  const t0 = Date.now();

  tracer?.emit("sales_hint_persistence_started", {
    shop_id: input.shopId,
    source,
    event_name: input.eventName,
  });

  if (!isSalesHintPersistenceEnabled()) {
    return { persisted: false, reason: "flag_off" };
  }
  if (!isUuid(input.shopId)) {
    tracer?.emit("sales_hint_persistence_failed", {
      shop_id: input.shopId,
      source,
      reason: "invalid_scope",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, reason: "invalid_scope" };
  }
  if (!EVENT_NAMES.has(input.eventName)) {
    return { persisted: false, reason: "invalid_event" };
  }
  if (!OPPORTUNITY_TYPES.has(input.hint.opportunity_type)) {
    return { persisted: false, reason: "invalid_type" };
  }
  if (!MOMENTS.has(input.hint.suggested_moment)) {
    return { persisted: false, reason: "invalid_moment" };
  }

  const row = {
    shop_id: input.shopId,
    customer_id: isUuid(input.customerId) ? input.customerId : null,
    opportunity_id: isUuid(input.opportunityId) ? input.opportunityId : null,
    thread_id:
      typeof input.threadId === "string" &&
      input.threadId.length > 0 &&
      input.threadId.length <= 128
        ? input.threadId
        : null,
    event_name: input.eventName,
    opportunity_type: input.hint.opportunity_type,
    score: clampScore(input.hint.score),
    confidence: clam01OrZero(input.hint.confidence),
    suggested_moment: input.hint.suggested_moment,
    should_offer_now: Boolean(input.hint.should_offer_now),
    applied: Boolean(input.applied),
    skipped_reason: safeShortString(input.skippedReason ?? null, 64),
    source,
  };

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("sales_hint_events").insert(row);
    const duration = Date.now() - t0;
    if (error) {
      tracer?.emit("sales_hint_persistence_failed", {
        shop_id: input.shopId,
        source,
        reason: error.code ?? "db_error",
        duration_ms: duration,
      });
      return { persisted: false, reason: error.code ?? "db_error" };
    }
    tracer?.emit("sales_hint_persistence_finished", {
      shop_id: input.shopId,
      source,
      event_name: input.eventName,
      duration_ms: duration,
    });
    return { persisted: true };
  } catch (err) {
    tracer?.emit("sales_hint_persistence_failed", {
      shop_id: input.shopId,
      source,
      reason: err instanceof Error ? err.name : "exception",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, reason: "exception" };
  }
}

function clam01OrZero(v: unknown): number {
  return typeof v === "number" ? clamp01(v) : 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Closed-loop conversion tracking
// ─────────────────────────────────────────────────────────────────────────────

export interface AttemptOpportunityConversionInput {
  shopId: string;
  customerId: string;
  threadId?: string | null;
  /** Booking timestamp anchor — when the appointment was created. */
  bookingCreatedAt?: Date;
  /** Window (minutes) to look back for an applied hint after a booking. */
  windowMinutes?: number;
  tracer?: SofiaTracer;
  source?: string;
}

export interface AttemptOpportunityConversionResult {
  converted: number;
  reason?: string;
}

/**
 * Conservative closed-loop helper. When a booking is created, look back for
 * an APPLIED hint in the same shop+customer (and same thread, when present)
 * within a short window. If the matching opportunity is still `detected`
 * and the type is in `BOOKING_CONVERTIBLE_TYPES`, transition it to
 * `converted`. Never marks `converted` without a matching applied hint AND
 * a compatible type.
 *
 * Safe to call after a booking write. Never throws.
 */
export async function attemptOpportunityConversion(
  input: AttemptOpportunityConversionInput,
): Promise<AttemptOpportunityConversionResult> {
  const tracer = input.tracer;
  const source = safeShortString(input.source ?? "sofia_sales_engine") ?? "sofia_sales_engine";
  if (!isUuid(input.shopId) || !isUuid(input.customerId)) {
    return { converted: 0, reason: "invalid_scope" };
  }
  const anchor = input.bookingCreatedAt ?? new Date();
  const windowMin = Math.max(1, Math.min(180, input.windowMinutes ?? 30));
  const since = new Date(anchor.getTime() - windowMin * 60_000).toISOString();
  const until = new Date(anchor.getTime() + 5 * 60_000).toISOString();

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let query = supabaseAdmin
      .from("sales_hint_events")
      .select("opportunity_id, opportunity_type, created_at, thread_id")
      .eq("shop_id", input.shopId)
      .eq("customer_id", input.customerId)
      .eq("applied", true)
      .gte("created_at", since)
      .lte("created_at", until)
      .order("created_at", { ascending: false })
      .limit(10);

    if (input.threadId) {
      query = query.eq("thread_id", input.threadId);
    }

    const { data, error } = await query;
    if (error || !data || data.length === 0) {
      return { converted: 0, reason: error?.code ?? "no_match" };
    }

    let converted = 0;
    const seen = new Set<string>();
    for (const row of data as Array<{
      opportunity_id: string | null;
      opportunity_type: string | null;
    }>) {
      const oppId = row.opportunity_id;
      const oppType = row.opportunity_type as OpportunityType | null;
      if (!oppId || !oppType || seen.has(oppId)) continue;
      if (!BOOKING_CONVERTIBLE_TYPES.has(oppType)) continue;
      seen.add(oppId);

      const { data: ok } = await supabaseAdmin.rpc("mark_opportunity_status", {
        _opportunity_id: oppId,
        _status: "converted",
        _reason: "booking_in_window",
      });
      if (ok === true) {
        converted += 1;
        tracer?.emit("opportunity_status_updated", {
          shop_id: input.shopId,
          source,
          opportunity_id: oppId,
          opportunity_type: oppType,
          new_status: "converted",
          window_minutes: windowMin,
        });
      }
    }

    return { converted };
  } catch (err) {
    return { converted: 0, reason: err instanceof Error ? err.name : "exception" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Convenience: persist a build result (generated + optionally applied/skipped)
// ─────────────────────────────────────────────────────────────────────────────

export interface PersistFromBuildInput {
  shopId: string;
  customerId?: string | null;
  threadId?: string | null;
  opportunityId?: string | null;
  hint: SofiaSalesHint;
  applied: boolean;
  source?: string;
  tracer?: SofiaTracer;
}

export async function persistGeneratedHint(input: PersistFromBuildInput): Promise<void> {
  await persistSalesHintEvent({
    shopId: input.shopId,
    customerId: input.customerId ?? null,
    threadId: input.threadId ?? null,
    opportunityId: input.opportunityId ?? null,
    eventName: "sales_hint_generated",
    hint: input.hint,
    applied: false,
    source: input.source,
    tracer: input.tracer,
  });
  if (input.applied) {
    await persistSalesHintEvent({
      shopId: input.shopId,
      customerId: input.customerId ?? null,
      threadId: input.threadId ?? null,
      opportunityId: input.opportunityId ?? null,
      eventName: "sales_hint_applied",
      hint: input.hint,
      applied: true,
      source: input.source,
      tracer: input.tracer,
    });
  }
}

export async function persistSkippedHint(args: {
  shopId: string;
  customerId?: string | null;
  threadId?: string | null;
  opportunityId?: string | null;
  reason: string;
  /** A representative opportunity, when one was considered. */
  opportunity?: SofiaOpportunity | null;
  tracer?: SofiaTracer;
  source?: string;
}): Promise<void> {
  if (!args.opportunity) return; // only persist skips with context to avoid noise
  const hint: SofiaSalesHint = {
    opportunity_type: args.opportunity.opportunity_type,
    priority: args.opportunity.priority,
    score: clampScore(args.opportunity.score),
    confidence: clamp01(args.opportunity.confidence),
    suggested_tone: "soft",
    suggested_moment: "never",
    advisory_text: "",
    should_offer_now: false,
    reason_code: args.opportunity.reason_code,
    generated_at: new Date().toISOString(),
  };
  await persistSalesHintEvent({
    shopId: args.shopId,
    customerId: args.customerId ?? null,
    threadId: args.threadId ?? null,
    opportunityId: args.opportunityId ?? null,
    eventName: "sales_hint_skipped",
    hint,
    applied: false,
    skippedReason: args.reason,
    source: args.source,
    tracer: args.tracer,
  });
}
