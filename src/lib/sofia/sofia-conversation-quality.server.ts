// Sofia Concierge — Conversation Quality Evaluation (PR-016).
//
// Observability-only framework that measures whether the Prompt Guidance
// (PR-015) and Decision Hints (PR-014) layers are actually improving the
// Sofia conversation. It compares a "Guidance ON" group against the
// "Guidance OFF" baseline using objective, deterministic signals derived
// from already-existing engines (ConversationState, DecisionHints,
// PromptGuidance, CacheMetrics).
//
// Strict guarantees:
//   - Never mutates Sofia behavior, prompts, tools, DB or business rules.
//   - Never executes anything.
//   - Never logs PII: phone, name, message text, prompts, tokens, secrets,
//     payment data or availability payloads.
//   - All emitted fields are numeric / enum / boolean.
//
// The output of evaluateConversationQuality() is a small JSON-serializable
// snapshot suitable for the future Conversation Quality Dashboard described
// in docs/SOFIA_CONVERSATION_QUALITY.md.

import type { SofiaConversationState } from "@/lib/sofia/sofia-conversation-state.server";
import type { SofiaDecisionHints } from "@/lib/sofia/sofia-decision-hints.server";
import type { SofiaPromptGuidance } from "@/lib/sofia/sofia-prompt-guidance.server";
import type { CacheMetricsSnapshot } from "@/lib/sofia/sofia-cache-metrics.server";
import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";

export type ConversationQualityBand = "excellent" | "very_good" | "good" | "fair" | "poor";

export type ConversationQualityExperimentGroup = "guidance_on" | "guidance_off";

export type ConversationQualityScoreBreakdown = {
  repetition_avoidance: number; // 0..20
  unnecessary_questions: number; // 0..15
  guidance_usage: number; // 0..15
  context_usage: number; // 0..15
  state_usage: number; // 0..10
  briefing_usage: number; // 0..15
  continuity: number; // 0..10
};

/** Public score type — value is 0..100, mirrors the band. */
export type ConversationQualityScore = {
  value: number; // 0..100
  band: ConversationQualityBand;
  breakdown: ConversationQualityScoreBreakdown;
};

export type SofiaConversationQuality = {
  experiment_group: ConversationQualityExperimentGroup;
  repeated_questions_detected: number;
  repeated_questions_avoided: number;
  unnecessary_questions: number;
  conversation_steps: number;
  estimated_turns_saved: number;
  guidance_used: boolean;
  hints_consumed: number;
  conversation_score: number; // 0..100
  quality_band: ConversationQualityBand;
  evaluated_at: string;
};

export type ConversationQualityInput = {
  state: SofiaConversationState | null;
  hints: SofiaDecisionHints | null;
  guidance: SofiaPromptGuidance | null;
  briefingEnabled: boolean;
  briefingCanBeUsed: boolean;
  briefingScore: number; // 0..100
  cache: CacheMetricsSnapshot;
  conversationSteps: number; // total previous turns in the thread (>=0)
};

function clamp(n: number, min = 0, max = 100): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function pickGroup(input: ConversationQualityInput): ConversationQualityExperimentGroup {
  return input.guidance?.applied ? "guidance_on" : "guidance_off";
}

/**
 * Heuristic for repeated-questions detection. We can't read message content
 * here (PII rule), so we approximate using the State Engine's missing_facts
 * count vs known_facts count over many conversation steps.
 *
 * A repeated question is *detected* when the conversation has progressed
 * many turns but the missing_facts list is still non-empty.
 */
function repeatedQuestionsDetected(input: ConversationQualityInput): number {
  if (!input.state) return 0;
  const missing = input.state.missing_facts.length;
  if (missing === 0) return 0;
  // After 3+ turns we expect missing facts to shrink. Each extra turn beyond
  // 3 with missing facts counts as one detected repeated question, capped.
  return clamp(Math.max(0, input.conversationSteps - 3) * missing, 0, 10);
}

/**
 * A repeated question is *avoided* when Guidance was applied AND the State
 * Engine had at least one known fact carried forward. We count one avoided
 * question per known fact (capped) since each known fact would otherwise be
 * re-asked.
 */
function repeatedQuestionsAvoided(input: ConversationQualityInput): number {
  if (!input.guidance?.applied) return 0;
  if (!input.state) return 0;
  return clamp(input.state.known_facts.length, 0, 10);
}

/**
 * Unnecessary questions: when should_ask_question=true even though
 * recommended_tool is set and Guidance is OFF. With Guidance ON the LLM is
 * advised to prefer tools, so this counts the deficit avoided.
 */
function unnecessaryQuestions(input: ConversationQualityInput): number {
  if (!input.state) return 0;
  if (!input.state.should_ask_question) return 0;
  if (!input.state.recommended_tool) return 0;
  return input.guidance?.applied ? 0 : 1;
}

/**
 * Estimated turns saved by Guidance: 1 turn per avoided repeated question,
 * plus 1 turn if an unnecessary question was avoided.
 */
function estimateTurnsSaved(
  avoided: number,
  unnecessaryAvoided: number,
  guidanceApplied: boolean,
): number {
  if (!guidanceApplied) return 0;
  return clamp(avoided + unnecessaryAvoided, 0, 10);
}

function bandForScore(score: number): ConversationQualityBand {
  if (score >= 90) return "excellent";
  if (score >= 75) return "very_good";
  if (score >= 60) return "good";
  if (score >= 40) return "fair";
  return "poor";
}

function computeBreakdown(
  input: ConversationQualityInput,
  detected: number,
  avoided: number,
  unnecessary: number,
): ConversationQualityScoreBreakdown {
  // repetition_avoidance: full when avoided>=detected, scaled otherwise.
  const repetition_avoidance =
    detected === 0
      ? input.guidance?.applied
        ? 20
        : 14
      : clamp((avoided / Math.max(detected, 1)) * 20, 0, 20);

  // unnecessary_questions: full marks when none, otherwise penalize.
  const unnecessary_questions = clamp(15 - unnecessary * 5, 0, 15);

  // guidance_usage: combines applied flag + guidance quality score.
  const guidance_usage = input.guidance?.applied
    ? clamp((input.guidance.qualityScore / 100) * 15, 0, 15)
    : 0;

  // context_usage: briefing usable AND injected counts as context use.
  const context_usage =
    input.briefingEnabled && input.briefingCanBeUsed
      ? clamp((input.briefingScore / 100) * 15, 0, 15)
      : 5;

  // state_usage: known_facts count scaled.
  const state_usage = input.state ? clamp(input.state.known_facts.length * 2, 0, 10) : 0;

  // briefing_usage: validator score scaled, only counted if briefing is on.
  const briefing_usage = input.briefingEnabled ? clamp((input.briefingScore / 100) * 15, 0, 15) : 7;

  // continuity: penalize per detected repeated question, reward Guidance.
  const continuity = clamp(10 - detected + (input.guidance?.applied ? 2 : 0), 0, 10);

  return {
    repetition_avoidance,
    unnecessary_questions,
    guidance_usage,
    context_usage,
    state_usage,
    briefing_usage,
    continuity,
  };
}

function sumBreakdown(b: ConversationQualityScoreBreakdown): number {
  return clamp(
    b.repetition_avoidance +
      b.unnecessary_questions +
      b.guidance_usage +
      b.context_usage +
      b.state_usage +
      b.briefing_usage +
      b.continuity,
    0,
    100,
  );
}

function computeConversationQualityScore(
  input: ConversationQualityInput,
): ConversationQualityScore {
  const detected = repeatedQuestionsDetected(input);
  const avoided = repeatedQuestionsAvoided(input);
  const unnecessary = unnecessaryQuestions(input);
  const breakdown = computeBreakdown(input, detected, avoided, unnecessary);
  const value = sumBreakdown(breakdown);
  return { value, band: bandForScore(value), breakdown };
}

export function evaluateConversationQuality(
  input: ConversationQualityInput,
): SofiaConversationQuality {
  const detected = repeatedQuestionsDetected(input);
  const avoided = repeatedQuestionsAvoided(input);
  const unnecessary = unnecessaryQuestions(input);
  const guidanceApplied = Boolean(input.guidance?.applied);
  const turnsSaved = estimateTurnsSaved(avoided, unnecessary, guidanceApplied);
  const score = computeConversationQualityScore(input);

  return {
    experiment_group: pickGroup(input),
    repeated_questions_detected: detected,
    repeated_questions_avoided: avoided,
    unnecessary_questions: unnecessary,
    conversation_steps: Math.max(0, Math.round(input.conversationSteps)),
    estimated_turns_saved: turnsSaved,
    guidance_used: guidanceApplied,
    hints_consumed: input.hints ? (input.hints.recommended_tool ? 1 : 0) : 0,
    conversation_score: score.value,
    quality_band: score.band,
    evaluated_at: new Date().toISOString(),
  };
}

/**
 * Trace emission. Strictly numeric / enum / boolean fields. Never logs PII,
 * message bodies, prompts, tokens, secrets, payment data or availability.
 */
export function emitConversationQualityTrace(
  tracer: SofiaTracer | null | undefined,
  q: SofiaConversationQuality,
): void {
  if (!tracer) return;
  tracer.emit("conversation_quality_started", {
    experiment_group: q.experiment_group,
    guidance_used: q.guidance_used,
  });
  tracer.emit("conversation_quality_finished", {
    score: q.conversation_score,
    quality_band: q.quality_band,
    experiment_group: q.experiment_group,
    repeated_questions_detected: q.repeated_questions_detected,
    repeated_questions_avoided: q.repeated_questions_avoided,
    unnecessary_questions: q.unnecessary_questions,
    estimated_turns_saved: q.estimated_turns_saved,
    guidance_used: q.guidance_used,
    hints_consumed: q.hints_consumed,
    conversation_steps: q.conversation_steps,
  });
}
