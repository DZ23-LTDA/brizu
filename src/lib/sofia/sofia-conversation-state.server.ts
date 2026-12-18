// Sofia Concierge — Conversation State Engine (PR-012).
//
// Observability-only. Computes an advisory ConversationState derived from:
// - PR-011 intent classification
// - light message inspection (no PII retained)
// - request context (persona, requested context)
//
// This module does NOT alter prompts, tools, or final responses. It exists
// so the Sofia Concierge roadmap (PR-013+) has a stable, measurable state
// to gate future behavior on.

import type { UIMessage } from "ai";
import type {
  SofiaClassification,
  SofiaIntent,
  SofiaJourneyStage,
} from "@/lib/sofia/sofia-intent-classifier.server";

export type SofiaNextStep =
  | "ask_service"
  | "ask_professional"
  | "ask_date"
  | "ask_time"
  | "query_availability"
  | "confirm_booking"
  | "human_handoff"
  | "answer_question"
  | "wait_for_user"
  | "unknown";

export type SofiaKnownFact =
  | "client_identified"
  | "service_defined"
  | "professional_defined"
  | "date_defined"
  | "time_defined"
  | "intent_booking"
  | "intent_reschedule"
  | "intent_cancel"
  | "human_handoff_context"
  | "confirmation_pending"
  | "booking_created";

export type SofiaMissingFact =
  | "service_id"
  | "professional_id"
  | "date"
  | "time"
  | "client_id"
  | "confirmation";

export type SofiaConversationState = {
  intent: SofiaIntent;
  journey_stage: SofiaJourneyStage;
  known_facts: SofiaKnownFact[];
  missing_facts: SofiaMissingFact[];
  next_step: SofiaNextStep;
  next_question_hint: string | null;
  should_ask_question: boolean;
  should_use_tool: boolean;
  recommended_tool: string | null;
  confidence: number;
  reason_code: string;
  blocking_reason: string | null;
  updated_at: string;
};

export type StateEngineContext = {
  hasIdentifiedClient: boolean;
  hasRecentBooking: boolean;
  hasPendingConfirmation: boolean;
  hasBookingCreated: boolean;
};

const MAX_SCAN = 1000;

// Patterns kept generic — match presence of a fact, never extract the value.
const SERVICE_HINT =
  /\b(corte|barba|combo|sobrancelha|platinado|pigmenta[çc][ãa]o|hidrata[çc][ãa]o)\b/i;
const PROFESSIONAL_HINT =
  /\b(com (o |a )?(jo[ãa]o|jose|maria|pedro|lucas|bruno|carlos|rafael|t[ií]o|mestre|barbeiro)\b|\bcom o\b|\bcom a\b)/i;
const DATE_HINT =
  /\b(hoje|amanh[ãa]|depois de amanh[ãa]|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo|\d{1,2}\/\d{1,2}(\/\d{2,4})?)\b/i;
const TIME_HINT = /\b(\d{1,2}\s?(h|:\d{2})|meio[- ]?dia|de manh[ãa]|[àa] tarde|[àa] noite)\b/i;
const CONFIRM_HINT = /\b(confirma|confirmo|fechado|pode marcar|t[áa] bom|ok|tudo certo)\b/i;

function lastUserText(messages: UIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    const parts = Array.isArray(m.parts) ? m.parts : [];
    const text = parts
      .map((p) =>
        p && typeof p === "object" && "type" in p && p.type === "text" && "text" in p
          ? String((p as { text?: unknown }).text ?? "")
          : "",
      )
      .join(" ")
      .trim();
    if (text) return text.slice(0, MAX_SCAN).toLowerCase();
  }
  return "";
}

function deriveKnownFacts(
  text: string,
  intent: SofiaIntent,
  ctx: StateEngineContext,
): SofiaKnownFact[] {
  const facts = new Set<SofiaKnownFact>();
  if (ctx.hasIdentifiedClient) facts.add("client_identified");
  if (ctx.hasPendingConfirmation) facts.add("confirmation_pending");
  if (ctx.hasBookingCreated) facts.add("booking_created");
  if (intent === "book_appointment") facts.add("intent_booking");
  if (intent === "reschedule_appointment") facts.add("intent_reschedule");
  if (intent === "cancel_appointment") facts.add("intent_cancel");
  if (intent === "human_handoff" || intent === "complaint") facts.add("human_handoff_context");
  if (SERVICE_HINT.test(text)) facts.add("service_defined");
  if (PROFESSIONAL_HINT.test(text)) facts.add("professional_defined");
  if (DATE_HINT.test(text)) facts.add("date_defined");
  if (TIME_HINT.test(text)) facts.add("time_defined");
  if (CONFIRM_HINT.test(text) && (ctx.hasPendingConfirmation || intent === "book_appointment")) {
    facts.add("confirmation_pending");
  }
  return Array.from(facts);
}

function deriveMissingFacts(intent: SofiaIntent, known: Set<SofiaKnownFact>): SofiaMissingFact[] {
  const bookingFlow = intent === "book_appointment" || intent === "reschedule_appointment";
  if (!bookingFlow) return [];
  const missing: SofiaMissingFact[] = [];
  if (!known.has("service_defined")) missing.push("service_id");
  if (!known.has("professional_defined")) missing.push("professional_id");
  if (!known.has("date_defined")) missing.push("date");
  if (!known.has("time_defined")) missing.push("time");
  if (!known.has("client_identified")) missing.push("client_id");
  if (!known.has("booking_created")) missing.push("confirmation");
  return missing;
}

function deriveNextStep(
  intent: SofiaIntent,
  missing: SofiaMissingFact[],
  known: Set<SofiaKnownFact>,
): { next_step: SofiaNextStep; hint: string | null } {
  if (intent === "human_handoff" || known.has("human_handoff_context")) {
    return { next_step: "human_handoff", hint: null };
  }
  if (
    intent === "ask_price" ||
    intent === "ask_services" ||
    intent === "ask_professional" ||
    intent === "ask_location" ||
    intent === "ask_hours" ||
    intent === "ask_promotion" ||
    intent === "loyalty" ||
    intent === "payment" ||
    intent === "review"
  ) {
    return { next_step: "answer_question", hint: null };
  }
  if (intent === "book_appointment" || intent === "reschedule_appointment") {
    if (missing.includes("service_id")) return { next_step: "ask_service", hint: "service" };
    if (missing.includes("date")) return { next_step: "ask_date", hint: "date" };
    if (missing.includes("time")) return { next_step: "query_availability", hint: "time" };
    if (missing.includes("professional_id"))
      return { next_step: "ask_professional", hint: "professional" };
    if (missing.includes("confirmation"))
      return { next_step: "confirm_booking", hint: "confirmation" };
    return { next_step: "confirm_booking", hint: "confirmation" };
  }
  if (intent === "check_availability")
    return { next_step: "query_availability", hint: "availability" };
  if (intent === "cancel_appointment") return { next_step: "answer_question", hint: "cancel" };
  if (intent === "unknown") return { next_step: "wait_for_user", hint: null };
  return { next_step: "unknown", hint: null };
}

const STEP_TO_TOOL: Partial<Record<SofiaNextStep, string>> = {
  query_availability: "check_availability_for_service",
  confirm_booking: "book_appointment_safe",
  ask_service: "query_services",
  ask_professional: "query_professionals",
};

export function computeConversationState(
  classification: SofiaClassification,
  messages: UIMessage[],
  ctx: StateEngineContext,
): SofiaConversationState {
  const text = lastUserText(messages);
  const knownArr = deriveKnownFacts(text, classification.intent, ctx);
  const known = new Set(knownArr);
  const missing = deriveMissingFacts(classification.intent, known);
  const { next_step, hint } = deriveNextStep(classification.intent, missing, known);

  const tool = STEP_TO_TOOL[next_step] ?? classification.recommended_next_tools[0] ?? null;
  const should_use_tool =
    Boolean(tool) &&
    (next_step === "query_availability" ||
      next_step === "confirm_booking" ||
      classification.needs_tool);
  const should_ask_question =
    !should_use_tool &&
    (next_step === "ask_service" ||
      next_step === "ask_professional" ||
      next_step === "ask_date" ||
      next_step === "ask_time");

  const blocking_reason =
    next_step === "human_handoff"
      ? "handoff_requested"
      : classification.intent === "complaint"
        ? "complaint_detected"
        : null;

  return {
    intent: classification.intent,
    journey_stage: classification.journey_stage,
    known_facts: knownArr,
    missing_facts: missing,
    next_step,
    next_question_hint: hint,
    should_ask_question,
    should_use_tool,
    recommended_tool: tool,
    confidence: classification.confidence,
    reason_code: `intent:${classification.intent};step:${next_step}`,
    blocking_reason,
    updated_at: new Date().toISOString(),
  };
}
