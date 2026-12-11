// Sofia Concierge — Decision Hint Engine (PR-014).
//
// Generates advisory hints from the ConversationState + Briefing metadata.
// Strictly observability-only:
//   - never executes any tool;
//   - never confirms booking/payment/availability;
//   - never mutates ConversationState;
//   - never alters prompts in this PR (object is merely exposed);
//   - when SOFIA_DECISION_HINTS_ENABLED !== "true", returns null (no-op).
//
// Safety: no PII; only enum-like fields and quality scores.

import type { SofiaConversationState } from "@/lib/sofia-conversation-state.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";

export type SofiaDecisionHints = {
  recommended_tool: string | null;
  recommended_next_step: string;
  ask_question: string | null;
  skip_question: boolean;
  confidence: number;
  blocking_reason: string | null;
  advisory_only: true;
  generated_at: string;
};

export type DecisionHintInput = {
  state: SofiaConversationState;
  briefingQuality?: number | null;
  briefingCanBeUsed?: boolean;
  contextQuality?: number | null;
  hasBookingCreated?: boolean;
  hasAvailabilityChecked?: boolean;
};

export function isDecisionHintsEnabled(): boolean {
  return lerAmbiente("SOFIA_DECISION_HINTS_ENABLED") === "true";
}

export function generateDecisionHints(input: DecisionHintInput): SofiaDecisionHints | null {
  if (!isDecisionHintsEnabled()) return null;
  const { state } = input;

  // Rule overrides (deterministic, no side-effects).
  let recommended_tool = state.recommended_tool;
  let recommended_next_step: string = state.next_step;
  let ask_question = state.should_ask_question ? state.next_question_hint : null;
  let skip_question = false;

  if (input.hasBookingCreated) {
    recommended_tool = null;
    recommended_next_step = "wait_for_user";
    ask_question = null;
    skip_question = true;
  } else if (
    input.hasAvailabilityChecked &&
    (state.next_step === "query_availability" || state.next_step === "ask_time")
  ) {
    recommended_tool = "book_appointment_safe";
    recommended_next_step = "confirm_booking";
    ask_question = "confirmation";
    skip_question = false;
  } else if (
    state.intent === "book_appointment" &&
    state.known_facts.includes("service_defined") &&
    state.known_facts.includes("professional_defined") &&
    state.known_facts.includes("date_defined") &&
    !state.known_facts.includes("time_defined")
  ) {
    recommended_tool = "check_availability_for_service";
    recommended_next_step = "query_availability";
    ask_question = null;
    skip_question = true;
  }

  if (state.blocking_reason) {
    recommended_tool = null;
    recommended_next_step = "human_handoff";
    ask_question = null;
    skip_question = true;
  }

  return {
    recommended_tool,
    recommended_next_step,
    ask_question,
    skip_question,
    confidence: state.confidence,
    blocking_reason: state.blocking_reason,
    advisory_only: true,
    generated_at: new Date().toISOString(),
  };
}
