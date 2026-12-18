// Sofia Relationship Engine — Relationship Hints (PR-031).
//
// Converts a computed RelationshipHealth into ONE advisory hint per turn.
// Pure function: emits only trace events; never writes storage, never sends
// WhatsApp, never creates campaigns, never alters Sofia prompts/tools/rules.
//
// SAFETY CONTRACT (do not weaken without security review):
//  - Never reads/logs PII (phone, name, email, message, prompt, token, secret).
//  - At most ONE hint per turn (highest priority eligible).
//  - Disabled by SOFIA_RELATIONSHIP_ENGINE_ENABLED !== "true".
//  - Suppressed on unsafe contexts (complaint, cancellation, human handoff,
//    technical issue), low score, low confidence, or missing scope.
//  - Output is advisory copy only — no prices, promos, names, or promises.

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type { RelationshipHealth } from "@/lib/sofia/sofia-relationship-engine.server";

// ─────────────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────────────

export type RelationshipHintType =
  | "reengage_client"
  | "thank_loyal_client"
  | "invite_loyalty"
  | "ask_feedback"
  | "suggest_return_visit"
  | "birthday_care"
  | "vip_attention"
  | "human_follow_up"
  | "unknown";

export type RelationshipHintPriority = "low" | "medium" | "high" | "critical";

export type RelationshipHintMoment = "now" | "after_booking" | "post_service" | "later" | "never";

export interface SofiaRelationshipHint {
  hint_type: RelationshipHintType;
  priority: RelationshipHintPriority;
  score: number; // 0..100 (relationship_score)
  confidence: number; // 0..1
  suggested_moment: RelationshipHintMoment;
  /** Generic advisory copy — never PII, never promos, never promises. */
  advisory_text: string;
  /** Whether the moment matches the current turn ("now" → true). */
  should_act_now: boolean;
  reason_code: string;
  generated_at: string;
}

export interface BuildRelationshipHintsInput {
  health: RelationshipHealth | null;
  context: {
    intent?: string | null;
    journey_stage?: string | null;
    conversation_state?: string | null;
    shop_id?: string | null;
    thread_id?: string | null;
  };
  tracer?: SofiaTracer;
}

export interface RelationshipHintsResult {
  enabled: boolean;
  hint: SofiaRelationshipHint | null;
  reason:
    | "flag_off"
    | "no_health"
    | "unsafe_context"
    | "low_confidence"
    | "low_score"
    | "no_signal"
    | "ok";
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const MIN_CONFIDENCE = 0.35;

const UNSAFE_INTENTS: ReadonlySet<string> = new Set([
  "complaint",
  "reclamacao",
  "reclamação",
  "cancellation",
  "cancelamento",
  "human_handoff",
  "talk_to_human",
  "atendente",
  "support",
  "refund",
  "reembolso",
  "problema",
  "tech_issue",
  "bug",
  "error_report",
]);

const UNSAFE_JOURNEY_STAGES: ReadonlySet<string> = new Set([
  "cancellation",
  "cancellation_flow",
  "complaint",
  "support",
  "human_handoff",
  "issue_resolution",
]);

const UNSAFE_STATES: ReadonlySet<string> = new Set([
  "cancellation",
  "complaint",
  "human_required",
  "blocked",
  "error",
]);

const ADVISORY: Record<RelationshipHintType, string> = {
  reengage_client:
    "Cliente com longo intervalo sem retorno; acolher primeiro, depois sugerir retorno de forma leve.",
  thank_loyal_client:
    "Cliente fiel e recorrente; demonstrar reconhecimento natural, sem prometer benefícios.",
  invite_loyalty:
    "Perfil compatível com programa de fidelidade; mencionar como informação, não como venda.",
  ask_feedback: "Boa oportunidade para perguntar feedback de forma leve, sem pressão.",
  suggest_return_visit:
    "Intervalo acima do habitual deste perfil; comentar de forma sutil, sem cobrança.",
  birthday_care:
    "Período sensível (aniversário próximo); uma saudação natural basta, sem prometer brinde.",
  vip_attention: "Cliente de alto valor; oferecer atenção diferenciada, sem pressão comercial.",
  human_follow_up:
    "Relacionamento em estado crítico; considerar revisão humana antes de qualquer ação ativa.",
  unknown: "",
};

const MOMENT_BY_TYPE: Record<RelationshipHintType, RelationshipHintMoment> = {
  reengage_client: "now",
  thank_loyal_client: "after_booking",
  invite_loyalty: "after_booking",
  ask_feedback: "post_service",
  suggest_return_visit: "later",
  birthday_care: "now",
  vip_attention: "now",
  human_follow_up: "now",
  unknown: "never",
};

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

export function isRelationshipEngineEnabled(): boolean {
  return lerAmbiente("SOFIA_RELATIONSHIP_ENGINE_ENABLED") === "true";
}

function isUnsafeContext(ctx: BuildRelationshipHintsInput["context"]): boolean {
  const intent = (ctx.intent ?? "").toLowerCase();
  const stage = (ctx.journey_stage ?? "").toLowerCase();
  const state = (ctx.conversation_state ?? "").toLowerCase();
  if (intent && UNSAFE_INTENTS.has(intent)) return true;
  if (stage && UNSAFE_JOURNEY_STAGES.has(stage)) return true;
  if (state && UNSAFE_STATES.has(state)) return true;
  return false;
}

function shouldActNow(
  moment: RelationshipHintMoment,
  ctx: BuildRelationshipHintsInput["context"],
): boolean {
  if (moment === "never") return false;
  if (moment === "now") return true;
  const stage = (ctx.journey_stage ?? "").toLowerCase();
  if (moment === "after_booking") return stage === "post_booking" || stage === "post_service";
  if (moment === "post_service") return stage === "post_service";
  return false;
}

function pickHintType(h: RelationshipHealth): {
  type: RelationshipHintType;
  priority: RelationshipHintPriority;
  reason_code: string;
} {
  // Highest-impact rule wins; conservative ordering.
  if (h.recovery_priority === "critical" || h.churn_risk === "critical") {
    return { type: "human_follow_up", priority: "critical", reason_code: "critical_recovery" };
  }
  if (h.recovery_priority === "high" || h.churn_risk === "high") {
    return { type: "reengage_client", priority: "high", reason_code: "high_churn" };
  }
  if (h.inactivity_risk === "high" || h.inactivity_risk === "critical") {
    return {
      type: "suggest_return_visit",
      priority: "medium",
      reason_code: "high_inactivity",
    };
  }
  if (h.relationship_band === "excellent" && h.loyalty_strength === "strong") {
    return { type: "vip_attention", priority: "medium", reason_code: "vip_loyal" };
  }
  if (h.relationship_band === "excellent" || h.relationship_band === "good") {
    if (h.loyalty_strength === "none" || h.loyalty_strength === "weak") {
      return { type: "invite_loyalty", priority: "low", reason_code: "loyalty_gap" };
    }
    return { type: "thank_loyal_client", priority: "low", reason_code: "stable_relationship" };
  }
  if (h.relationship_band === "regular" && h.history_size >= 2) {
    return { type: "ask_feedback", priority: "low", reason_code: "regular_band" };
  }
  return { type: "unknown", priority: "low", reason_code: "no_signal" };
}

/**
 * Build at most one advisory relationship hint from a RelationshipHealth.
 * Pure function — emits only trace events; never writes to storage.
 */
export function buildSofiaRelationshipHints(
  input: BuildRelationshipHintsInput,
): RelationshipHintsResult {
  const { health, context, tracer } = input;

  if (!isRelationshipEngineEnabled()) {
    return { enabled: false, hint: null, reason: "flag_off" };
  }

  if (!health) {
    tracer?.emit("relationship_hint_skipped", {
      shop_id: context.shop_id ?? null,
      thread_id: context.thread_id ?? null,
      reason: "no_health",
    });
    return { enabled: true, hint: null, reason: "no_health" };
  }

  if (isUnsafeContext(context)) {
    tracer?.emit("relationship_hint_skipped", {
      shop_id: context.shop_id ?? null,
      thread_id: context.thread_id ?? null,
      reason: "unsafe_context",
      score: health.relationship_score,
      confidence: health.confidence,
    });
    return { enabled: true, hint: null, reason: "unsafe_context" };
  }

  if (health.confidence < MIN_CONFIDENCE) {
    tracer?.emit("relationship_hint_skipped", {
      shop_id: context.shop_id ?? null,
      thread_id: context.thread_id ?? null,
      reason: "low_confidence",
      score: health.relationship_score,
      confidence: health.confidence,
    });
    return { enabled: true, hint: null, reason: "low_confidence" };
  }

  const picked = pickHintType(health);
  if (picked.type === "unknown") {
    tracer?.emit("relationship_hint_skipped", {
      shop_id: context.shop_id ?? null,
      thread_id: context.thread_id ?? null,
      reason: "no_signal",
      score: health.relationship_score,
      confidence: health.confidence,
    });
    return { enabled: true, hint: null, reason: "no_signal" };
  }

  const moment = MOMENT_BY_TYPE[picked.type];
  const hint: SofiaRelationshipHint = {
    hint_type: picked.type,
    priority: picked.priority,
    score: health.relationship_score,
    confidence: health.confidence,
    suggested_moment: moment,
    advisory_text: ADVISORY[picked.type],
    should_act_now: shouldActNow(moment, context),
    reason_code: picked.reason_code,
    generated_at: new Date().toISOString(),
  };

  tracer?.emit("relationship_hint_generated", {
    shop_id: context.shop_id ?? null,
    thread_id: context.thread_id ?? null,
    hint_type: hint.hint_type,
    priority: hint.priority,
    score: hint.score,
    confidence: hint.confidence,
    suggested_moment: hint.suggested_moment,
    should_act_now: hint.should_act_now,
    reason_code: hint.reason_code,
  });

  return { enabled: true, hint, reason: "ok" };
}
