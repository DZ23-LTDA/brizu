// Sofia Relationship Engine — Relationship Hint Persistence (PR-032).
//
// Best-effort insert of relationship hint events into
// `public.sofia_relationship_hint_events`. Mirrors the safety contract of
// sales-hint-persistence (PR-027).
//
// SAFETY CONTRACT (do not weaken without security review):
//  - NEVER persists PII (phone, name, email, message, prompt, token, secret,
//    customer free-text). Only enums, ids, scores, booleans, reason codes.
//  - NEVER throws. Never blocks the Sofia response.
//  - Writes use `supabaseAdmin` (service role); RLS restricts SELECT to
//    owners/staff/super_admin and forbids client writes.
//  - Gated by SOFIA_RELATIONSHIP_HINT_PERSISTENCE_ENABLED (default OFF).

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type {
  RelationshipHintType,
  RelationshipHintPriority,
  RelationshipHintMoment,
  SofiaRelationshipHint,
} from "@/lib/sofia/sofia-relationship-hints.server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: string | null | undefined): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

const EVENT_NAMES = new Set<RelationshipHintEventName>([
  "relationship_hint_generated",
  "relationship_hint_skipped",
]);

const HINT_TYPES: ReadonlySet<RelationshipHintType> = new Set<RelationshipHintType>([
  "reengage_client",
  "thank_loyal_client",
  "invite_loyalty",
  "ask_feedback",
  "suggest_return_visit",
  "birthday_care",
  "vip_attention",
  "human_follow_up",
  "unknown",
]);

const PRIORITIES: ReadonlySet<RelationshipHintPriority> = new Set<RelationshipHintPriority>([
  "low",
  "medium",
  "high",
  "critical",
]);

const MOMENTS: ReadonlySet<RelationshipHintMoment> = new Set<RelationshipHintMoment>([
  "now",
  "after_booking",
  "post_service",
  "later",
  "never",
]);

function clampScore(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}
function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}
function safeShortString(v: unknown, max = 64): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > max) return null;
  return s;
}
function safeThreadId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (v.length === 0 || v.length > 128) return null;
  return v;
}

export type RelationshipHintEventName = "relationship_hint_generated" | "relationship_hint_skipped";

export interface PersistRelationshipHintEventInput {
  shopId: string;
  customerId?: string | null;
  threadId?: string | null;
  eventName: RelationshipHintEventName;
  hintType: RelationshipHintType;
  priority: RelationshipHintPriority;
  score: number;
  confidence: number;
  suggestedMoment: RelationshipHintMoment;
  shouldActNow: boolean;
  reasonCode?: string | null;
  source?: string;
  tracer?: SofiaTracer;
}

export interface PersistRelationshipHintEventResult {
  persisted: boolean;
  reason?: string;
}

export function isRelationshipHintPersistenceEnabled(): boolean {
  return lerAmbiente("SOFIA_RELATIONSHIP_HINT_PERSISTENCE_ENABLED") === "true";
}

async function persistRelationshipHintEvent(
  input: PersistRelationshipHintEventInput,
): Promise<PersistRelationshipHintEventResult> {
  const tracer = input.tracer;
  const source =
    safeShortString(input.source ?? "sofia_relationship_engine") ?? "sofia_relationship_engine";
  const t0 = Date.now();

  tracer?.emit("relationship_hint_persistence_started", {
    shop_id: input.shopId,
    source,
    event_name: input.eventName,
  });

  if (!isRelationshipHintPersistenceEnabled()) {
    return { persisted: false, reason: "flag_off" };
  }
  if (!isUuid(input.shopId)) {
    tracer?.emit("relationship_hint_persistence_failed", {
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
  if (!HINT_TYPES.has(input.hintType)) {
    return { persisted: false, reason: "invalid_type" };
  }
  if (!PRIORITIES.has(input.priority)) {
    return { persisted: false, reason: "invalid_priority" };
  }
  if (!MOMENTS.has(input.suggestedMoment)) {
    return { persisted: false, reason: "invalid_moment" };
  }

  const row = {
    shop_id: input.shopId,
    customer_id: isUuid(input.customerId) ? input.customerId : null,
    thread_id: safeThreadId(input.threadId),
    event_name: input.eventName,
    hint_type: input.hintType,
    priority: input.priority,
    score: clampScore(input.score),
    confidence: clamp01(input.confidence),
    suggested_moment: input.suggestedMoment,
    should_act_now: Boolean(input.shouldActNow),
    reason_code: safeShortString(input.reasonCode ?? null, 64),
    source,
  };

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("sofia_relationship_hint_events").insert(row);
    const duration = Date.now() - t0;
    if (error) {
      tracer?.emit("relationship_hint_persistence_failed", {
        shop_id: input.shopId,
        source,
        reason: error.code ?? "db_error",
        duration_ms: duration,
      });
      return { persisted: false, reason: error.code ?? "db_error" };
    }
    tracer?.emit("relationship_hint_persistence_finished", {
      shop_id: input.shopId,
      source,
      event_name: input.eventName,
      duration_ms: duration,
    });
    return { persisted: true };
  } catch (err) {
    tracer?.emit("relationship_hint_persistence_failed", {
      shop_id: input.shopId,
      source,
      reason: err instanceof Error ? err.name : "exception",
      duration_ms: Date.now() - t0,
    });
    return { persisted: false, reason: "exception" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Convenience: persist from a build result
// ─────────────────────────────────────────────────────────────────────────────

export interface PersistGeneratedRelationshipHintInput {
  shopId: string;
  customerId?: string | null;
  threadId?: string | null;
  hint: SofiaRelationshipHint;
  source?: string;
  tracer?: SofiaTracer;
}

export async function persistGeneratedRelationshipHint(
  input: PersistGeneratedRelationshipHintInput,
): Promise<void> {
  await persistRelationshipHintEvent({
    shopId: input.shopId,
    customerId: input.customerId ?? null,
    threadId: input.threadId ?? null,
    eventName: "relationship_hint_generated",
    hintType: input.hint.hint_type,
    priority: input.hint.priority,
    score: input.hint.score,
    confidence: input.hint.confidence,
    suggestedMoment: input.hint.suggested_moment,
    shouldActNow: input.hint.should_act_now,
    reasonCode: input.hint.reason_code,
    source: input.source,
    tracer: input.tracer,
  });
}

export interface PersistSkippedRelationshipHintInput {
  shopId: string;
  customerId?: string | null;
  threadId?: string | null;
  reason: string;
  /** Optional partial signals when known (score/confidence at skip time). */
  score?: number | null;
  confidence?: number | null;
  source?: string;
  tracer?: SofiaTracer;
}

export async function persistSkippedRelationshipHint(
  input: PersistSkippedRelationshipHintInput,
): Promise<void> {
  await persistRelationshipHintEvent({
    shopId: input.shopId,
    customerId: input.customerId ?? null,
    threadId: input.threadId ?? null,
    eventName: "relationship_hint_skipped",
    hintType: "unknown",
    priority: "low",
    score: typeof input.score === "number" ? input.score : 0,
    confidence: typeof input.confidence === "number" ? input.confidence : 0,
    suggestedMoment: "never",
    shouldActNow: false,
    reasonCode: input.reason,
    source: input.source,
    tracer: input.tracer,
  });
}
