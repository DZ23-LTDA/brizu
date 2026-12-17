// Sofia Cognitive Evaluation — PR-010.
// Measurement-only framework comparing the Sofia request behavior across
// experiment groups (baseline vs briefing). Pure observability:
//  - No behavior changes.
//  - No tool/prompt/db mutations.
//  - Never logs prompts, briefing content, or PII.
//
// Inputs are taken from already-existing observability primitives:
//  - CacheMetricsSnapshot (PR-003): cache totals/rates, per-tool execution.
//  - Briefing validation result (PR-007): score + can-be-used decision.
//  - Injection / shadow metadata (PR-008/009): assembled tokens + applied flag.
//
// Output is a small JSON-serializable summary suitable for the future
// dashboard described in docs/SOFIA_COGNITIVE_EVALUATION.md.

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import type { CacheMetricsSnapshot } from "@/lib/sofia/sofia-cache-metrics.server";

export type ExperimentGroup = "baseline" | "briefing";

export type EvaluationInput = {
  briefingEnabled: boolean;
  briefingValid: boolean;
  briefingScore: number; // 0..100 (0 when no briefing)
  briefingCanBeUsed: boolean;
  briefingTokens: number; // estimated tokens in briefing payload
  briefingDurationMs: number; // time spent building+validating briefing
  injectionApplied: boolean;
  systemPromptTokens: number; // estimated tokens of system prompt sent to LLM
  cache: CacheMetricsSnapshot;
};

export type EvaluationSnapshot = {
  experiment_group: ExperimentGroup;
  briefing_enabled: boolean;
  injection_applied: boolean;

  latency: {
    request_total_ms: number;
    briefing_ms: number;
    tools_total_ms: number;
  };
  tools: {
    invocations: number;
    errors: number;
    distinct: number;
  };
  cache: {
    hit_rate: number;
    miss_rate: number;
    bypass_rate: number;
    saved_time_ms: number;
    load_time_ms: number;
  };
  prompt: {
    system_tokens: number;
    briefing_tokens: number;
    total_tokens: number;
  };
  briefing: {
    valid: boolean;
    score: number;
    can_be_used: boolean;
  };
  cognitive_score: number; // 0..100
  score_breakdown: ScoreBreakdown;
};

export type ScoreBreakdown = {
  context: number; // 0..20  briefing presence + quality
  efficiency: number; // 0..20  fewer tool calls / errors
  cache_use: number; // 0..20  cache hit rate
  briefing_quality: number; // 0..15 score normalized
  consistency: number; // 0..15 errors / repeated tool patterns
  safety: number; // 0..10  validator passed, no injection when invalid
};

function clamp(n: number, min = 0, max = 100): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function pickGroup(input: EvaluationInput): ExperimentGroup {
  // The "briefing" group is anyone whose request actually had the briefing
  // path active (enabled AND validated as usable). Everyone else — flag off,
  // invalid briefing, score too low, injection gated out — is the control.
  if (input.briefingEnabled && input.briefingCanBeUsed) return "briefing";
  return "baseline";
}

function scoreBreakdown(input: EvaluationInput): ScoreBreakdown {
  const tools = Object.values(input.cache.by_tool);
  const invocations = tools.reduce((s, t) => s + t.invocations, 0);
  const errors = tools.reduce((s, t) => s + t.errors, 0);

  // context: did we actually load a briefing this turn?
  let context = 0;
  if (input.briefingEnabled) context += 10;
  if (input.briefingCanBeUsed) context += 10;

  // efficiency: penalize many tools / errors. 0 tools = full marks.
  const efficiencyPenalty = Math.min(20, invocations * 2 + errors * 4);
  const efficiency = clamp(20 - efficiencyPenalty, 0, 20);

  // cache_use: scaled to hit rate (only meaningful if there were lookups).
  const lookups = input.cache.totals.hit + input.cache.totals.miss + input.cache.totals.bypass;
  const cache_use = lookups > 0 ? clamp(input.cache.rates.hit_rate * 20, 0, 20) : 10;

  // briefing_quality: validator score scaled to 15.
  const briefing_quality = clamp((input.briefingScore / 100) * 15, 0, 15);

  // consistency: penalize per-tool repeated failures.
  const errRate = invocations > 0 ? errors / invocations : 0;
  const consistency = clamp(15 - errRate * 15, 0, 15);

  // safety: full marks unless injection happened with an invalid briefing.
  const unsafeInjection = input.injectionApplied && !input.briefingCanBeUsed;
  const safety = unsafeInjection ? 0 : 10;

  return { context, efficiency, cache_use, briefing_quality, consistency, safety };
}

function sumBreakdown(b: ScoreBreakdown): number {
  return clamp(
    b.context + b.efficiency + b.cache_use + b.briefing_quality + b.consistency + b.safety,
    0,
    100,
  );
}

export function evaluateSofiaTurn(input: EvaluationInput): EvaluationSnapshot {
  const tools = Object.values(input.cache.by_tool);
  const invocations = tools.reduce((s, t) => s + t.invocations, 0);
  const errors = tools.reduce((s, t) => s + t.errors, 0);
  const toolsTotalMs = tools.reduce((s, t) => s + t.execution_time_ms_total, 0);
  const breakdown = scoreBreakdown(input);

  return {
    experiment_group: pickGroup(input),
    briefing_enabled: input.briefingEnabled,
    injection_applied: input.injectionApplied,
    latency: {
      request_total_ms: input.cache.request_total_time_ms,
      briefing_ms: Math.max(0, Math.round(input.briefingDurationMs)),
      tools_total_ms: Math.round(toolsTotalMs),
    },
    tools: {
      invocations,
      errors,
      distinct: tools.length,
    },
    cache: {
      hit_rate: input.cache.rates.hit_rate,
      miss_rate: input.cache.rates.miss_rate,
      bypass_rate: input.cache.rates.bypass_rate,
      saved_time_ms: input.cache.totals.saved_time_ms,
      load_time_ms: input.cache.totals.load_time_ms,
    },
    prompt: {
      system_tokens: Math.max(0, Math.round(input.systemPromptTokens)),
      briefing_tokens: Math.max(0, Math.round(input.briefingTokens)),
      total_tokens: Math.max(0, Math.round(input.systemPromptTokens + input.briefingTokens)),
    },
    briefing: {
      valid: input.briefingValid,
      score: input.briefingScore,
      can_be_used: input.briefingCanBeUsed,
    },
    cognitive_score: sumBreakdown(breakdown),
    score_breakdown: breakdown,
  };
}

/** Emit evaluation trace events. Never logs prompt/briefing content. */
export function emitEvaluationTrace(
  tracer: SofiaTracer | null | undefined,
  snapshot: EvaluationSnapshot,
): void {
  if (!tracer) return;
  tracer.emit("evaluation_started", {
    experiment_group: snapshot.experiment_group,
    briefing_enabled: snapshot.briefing_enabled,
  });
  tracer.emit("evaluation_finished", {
    experiment_group: snapshot.experiment_group,
    briefing_enabled: snapshot.briefing_enabled,
    injection_applied: snapshot.injection_applied,
    cognitive_score: snapshot.cognitive_score,
    score_breakdown: snapshot.score_breakdown,
    latency: snapshot.latency,
    tools: snapshot.tools,
    cache: snapshot.cache,
    prompt: snapshot.prompt,
    briefing: snapshot.briefing,
  });
}

/** Rough token estimator (~4 chars/token). Server-only, no external deps. */
export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}
