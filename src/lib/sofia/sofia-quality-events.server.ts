// Sofia Concierge — Persisted Conversation Quality Events (PR-018 + PR-019).
//
// Server-only helper that sanitizes a `SofiaConversationQuality` snapshot and
// persists it into `public.sofia_quality_events` via the service-role client.
//
// SECURITY:
//   - Only persists numeric / enum / boolean aggregable fields.
//   - Never persists phone, name, email, message body, prompts, tokens or
//     secrets — those fields don't even reach this layer.
//   - PR-019: also persists `intent`, `journey_stage`, `persona`, `source`
//     when provided. All four are enum-like short strings, never free text.
//   - Best-effort: failures are swallowed so the Sofia request never breaks.
//   - Only the final aggregated `conversation_quality_finished` event is
//     persisted; the `started` event is not stored.

import type { SofiaConversationQuality } from "@/lib/sofia/sofia-conversation-quality.server";

export type PersistQualityEventInput = {
  shopId: string;
  userId?: string | null;
  threadId?: string | null;
  quality: SofiaConversationQuality;
  // PR-019 — optional enum-like analytics dimensions.
  intent?: string | null;
  journeyStage?: string | null;
  persona?: string | null;
  source?: string | null;
};

// Allowed bands and groups — anything else gets coerced to null.
const ALLOWED_BANDS = new Set(["excellent", "very_good", "good", "fair", "poor"]);
const ALLOWED_GROUPS = new Set(["guidance_on", "guidance_off"]);

// PR-019 — Allowlists mirror the DB CHECK constraints. Values outside become null.
const ALLOWED_INTENTS = new Set([
  "book_appointment",
  "reschedule_appointment",
  "cancel_appointment",
  "check_availability",
  "ask_price",
  "ask_services",
  "ask_professional",
  "ask_location",
  "ask_hours",
  "ask_promotion",
  "loyalty",
  "payment",
  "human_handoff",
  "complaint",
  "review",
  "unknown",
]);
const ALLOWED_JOURNEYS = new Set([
  "new_contact",
  "identified_client",
  "selecting_service",
  "selecting_professional",
  "selecting_time",
  "confirming_booking",
  "booking_created",
  "post_booking",
  "support",
  "handoff",
]);
const ALLOWED_SOURCES = new Set(["sofia_chat", "sofia_whatsapp", "sofia_test"]);

function toIntSafe(n: unknown, fallback = 0): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.max(0, Math.round(n));
}

function toNumericSafe(n: unknown): number | null {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  return n;
}

function trimId(v: unknown, max = 200): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t) return null;
  return t.slice(0, max);
}

function pickEnum(v: unknown, allow: Set<string>): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return allow.has(t) ? t : null;
}

/**
 * Persist a final quality snapshot. Best-effort — never throws.
 */
export async function persistConversationQualityFinished(
  input: PersistQualityEventInput,
): Promise<void> {
  try {
    if (!input.shopId) return;
    const q = input.quality;
    if (!q) return;

    const band = ALLOWED_BANDS.has(q.quality_band) ? q.quality_band : null;
    const group = ALLOWED_GROUPS.has(q.experiment_group) ? q.experiment_group : null;

    const row = {
      shop_id: input.shopId,
      user_id: trimId(input.userId, 64),
      thread_id: trimId(input.threadId, 200),
      event_name: "conversation_quality_finished",
      experiment_group: group,
      score: toNumericSafe(q.conversation_score),
      quality_band: band,
      repeated_questions_detected: toIntSafe(q.repeated_questions_detected),
      repeated_questions_avoided: toIntSafe(q.repeated_questions_avoided),
      unnecessary_questions: toIntSafe(q.unnecessary_questions),
      estimated_turns_saved: toIntSafe(q.estimated_turns_saved),
      guidance_used: Boolean(q.guidance_used),
      hints_consumed: toIntSafe(q.hints_consumed),
      conversation_steps:
        typeof q.conversation_steps === "number" && Number.isFinite(q.conversation_steps)
          ? Math.max(0, Math.round(q.conversation_steps))
          : null,
      // PR-019: analytics dimensions.
      intent: pickEnum(input.intent, ALLOWED_INTENTS),
      journey_stage: pickEnum(input.journeyStage, ALLOWED_JOURNEYS),
      persona: trimId(input.persona, 32),
      source: pickEnum(input.source, ALLOWED_SOURCES) ?? "sofia_chat",
    };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("sofia_quality_events").insert(row);
  } catch {
    // Best-effort: persistence must never break the Sofia response.
  }
}
