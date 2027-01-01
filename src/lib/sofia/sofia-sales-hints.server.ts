// Sofia Sales Engine — Opportunity Hint Surface (PR-026)
//
// Converts detected commercial opportunities into a compact, advisory hint
// the LLM can read as auxiliary context.
//
// SAFETY CONTRACT (do not weaken without security review):
//  - Never sells, never recommends aggressively, never executes tools.
//  - Never invents promotions, discounts, prices, or availability.
//  - Never confirms booking, payment, or stock.
//  - Never alters Sofia rules, prompts, decisions, or business policies.
//  - At most ONE hint per turn (the highest-scoring eligible opportunity).
//  - Requires score >= MIN_HINT_SCORE (70).
//  - Disabled by SOFIA_SALES_HINTS_ENABLED !== "true".
//  - Never reads/logs PII (phone, name, email, message, prompt, token, secret).

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type {
  OpportunityType,
  OpportunityPriority,
  SofiaOpportunity,
} from "@/lib/sofia/sofia-opportunity-engine.server";

// ─────────────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────────────

/** Suggested moment to surface a hint — advisory only. */
export type SofiaHintMoment = "now" | "after_booking" | "post_service" | "later" | "never";

/** Suggested tonal register — advisory only, never enforced. */
type SofiaHintTone = "soft" | "consultative" | "celebratory" | "informative";

export interface SofiaSalesHint {
  opportunity_type: OpportunityType;
  priority: OpportunityPriority;
  score: number;
  confidence: number;
  suggested_tone: SofiaHintTone;
  suggested_moment: SofiaHintMoment;
  /** Generic advisory text; never includes PII, promos, prices, or promises. */
  advisory_text: string;
  /** Whether the moment matches the current turn ("now" → true). */
  should_offer_now: boolean;
  reason_code: string;
  generated_at: string;
}

interface BuildSalesHintsInput {
  opportunities: ReadonlyArray<SofiaOpportunity>;
  /** Cognitive context — used to short-circuit on unsafe moments. */
  context: {
    intent?: string | null;
    journey_stage?: string | null;
    conversation_state?: string | null;
    shop_id?: string | null;
    thread_id?: string | null;
  };
  tracer?: SofiaTracer;
}

interface SalesHintsResult {
  enabled: boolean;
  applied: boolean;
  hint: SofiaSalesHint | null;
  /** Stable reason when no hint is surfaced. */
  reason:
    | "flag_off"
    | "no_opportunities"
    | "unsafe_context"
    | "below_threshold"
    | "wrong_moment"
    | "ok";
  /** Lightweight, advisory text block to inject into the prompt. */
  promptBlock: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

/** Minimum score required to surface ANY hint. */
const MIN_HINT_SCORE = 70;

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

// Moment classification per opportunity type. Conservative defaults.
const MOMENT_BY_TYPE: Record<OpportunityType, SofiaHintMoment> = {
  beard_combo: "now", // during service selection
  premium_upgrade: "later", // only if the customer signals interest
  haircut_frequency: "later",
  loyalty_invitation: "after_booking",
  membership_candidate: "after_booking",
  product_offer: "post_service",
  inactive_return: "now",
  vip_upgrade: "after_booking",
  birthday: "now",
  unknown: "never",
};

const TONE_BY_TYPE: Record<OpportunityType, SofiaHintTone> = {
  beard_combo: "consultative",
  premium_upgrade: "consultative",
  haircut_frequency: "soft",
  loyalty_invitation: "informative",
  membership_candidate: "consultative",
  product_offer: "informative",
  inactive_return: "soft",
  vip_upgrade: "celebratory",
  birthday: "celebratory",
  unknown: "soft",
};

// Generic advisory copy — NEVER includes prices, promos, names, or promises.
const ADVISORY_BY_TYPE: Record<OpportunityType, string> = {
  beard_combo:
    "Cliente costuma fazer um serviço só; mencionar como opção outro que combine, só se estiver na lista de serviços, sem insistir.",
  premium_upgrade:
    "Perfil compatível com serviços premium; apenas comentar quando fizer sentido na conversa.",
  haircut_frequency: "Intervalo entre visitas acima do habitual; tom leve, sem cobrança.",
  loyalty_invitation:
    "Programa de fidelidade disponível; convidar de forma natural após confirmar o agendamento.",
  membership_candidate:
    "Plano recorrente pode fazer sentido para este perfil; mencionar como informação, não como venda.",
  product_offer:
    "Loja vende produtos; comentar apenas se cliente demonstrar interesse, sem prometer estoque.",
  inactive_return: "Cliente retomando contato; acolher primeiro, vender depois (se for o caso).",
  vip_upgrade: "Perfil elegível para tier VIP; mencionar como reconhecimento, sem pressão.",
  birthday: "Aniversário próximo; uma saudação natural é suficiente, sem prometer brinde.",
  unknown: "",
};

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

export function isSalesHintsEnabled(): boolean {
  return lerAmbiente("SOFIA_SALES_HINTS_ENABLED") === "true";
}

function suggestedMoment(type: OpportunityType): SofiaHintMoment {
  return MOMENT_BY_TYPE[type] ?? "never";
}

function isUnsafeContext(ctx: BuildSalesHintsInput["context"]): boolean {
  const intent = (ctx.intent ?? "").toLowerCase();
  const stage = (ctx.journey_stage ?? "").toLowerCase();
  const state = (ctx.conversation_state ?? "").toLowerCase();
  if (intent && UNSAFE_INTENTS.has(intent)) return true;
  if (stage && UNSAFE_JOURNEY_STAGES.has(stage)) return true;
  if (state && UNSAFE_STATES.has(state)) return true;
  return false;
}

function shouldOfferNow(moment: SofiaHintMoment, ctx: BuildSalesHintsInput["context"]): boolean {
  if (moment === "never") return false;
  if (moment === "now") return true;
  // Heuristic alignment: "after_booking" only when the journey already passed booking.
  const stage = (ctx.journey_stage ?? "").toLowerCase();
  if (moment === "after_booking") return stage === "post_booking" || stage === "post_service";
  if (moment === "post_service") return stage === "post_service";
  return false;
}

function emitSkipped(
  tracer: SofiaTracer | undefined,
  reason: SalesHintsResult["reason"],
  ctx: BuildSalesHintsInput["context"],
  opp?: SofiaOpportunity,
): void {
  tracer?.emit("sales_hint_skipped", {
    shop_id: ctx.shop_id ?? null,
    thread_id: ctx.thread_id ?? null,
    reason,
    opportunity_type: opp?.opportunity_type ?? null,
    score: opp?.score ?? null,
    confidence: opp?.confidence ?? null,
    suggested_moment: opp ? suggestedMoment(opp.opportunity_type) : null,
    should_offer_now: false,
    reason_code: opp?.reason_code ?? null,
  });
}

/**
 * Build at most one advisory sales hint from a ranked list of opportunities.
 * Pure function — emits only trace events; never writes to storage.
 */
export function buildSofiaSalesHints(input: BuildSalesHintsInput): SalesHintsResult {
  const { opportunities, context, tracer } = input;

  if (!isSalesHintsEnabled()) {
    return { enabled: false, applied: false, hint: null, reason: "flag_off", promptBlock: null };
  }

  if (!opportunities || opportunities.length === 0) {
    emitSkipped(tracer, "no_opportunities", context);
    return {
      enabled: true,
      applied: false,
      hint: null,
      reason: "no_opportunities",
      promptBlock: null,
    };
  }

  if (isUnsafeContext(context)) {
    emitSkipped(tracer, "unsafe_context", context, opportunities[0]);
    return {
      enabled: true,
      applied: false,
      hint: null,
      reason: "unsafe_context",
      promptBlock: null,
    };
  }

  // Pick the highest-scoring opportunity above threshold.
  const sorted = [...opportunities].sort((a, b) => b.score - a.score);
  const top = sorted[0];

  if (!top || top.score < MIN_HINT_SCORE) {
    emitSkipped(tracer, "below_threshold", context, top);
    return {
      enabled: true,
      applied: false,
      hint: null,
      reason: "below_threshold",
      promptBlock: null,
    };
  }

  const moment = suggestedMoment(top.opportunity_type);
  const offerNow = shouldOfferNow(moment, context);

  if (moment === "never") {
    emitSkipped(tracer, "wrong_moment", context, top);
    return {
      enabled: true,
      applied: false,
      hint: null,
      reason: "wrong_moment",
      promptBlock: null,
    };
  }

  const tone = TONE_BY_TYPE[top.opportunity_type] ?? "soft";
  const advisory = ADVISORY_BY_TYPE[top.opportunity_type] ?? "";

  const hint: SofiaSalesHint = {
    opportunity_type: top.opportunity_type,
    priority: top.priority,
    score: top.score,
    confidence: top.confidence,
    suggested_tone: tone,
    suggested_moment: moment,
    advisory_text: advisory,
    should_offer_now: offerNow,
    reason_code: top.reason_code,
    generated_at: new Date().toISOString(),
  };

  tracer?.emit("sales_hint_generated", {
    shop_id: context.shop_id ?? null,
    thread_id: context.thread_id ?? null,
    opportunity_type: hint.opportunity_type,
    score: hint.score,
    confidence: hint.confidence,
    suggested_moment: hint.suggested_moment,
    should_offer_now: hint.should_offer_now,
    reason_code: hint.reason_code,
  });

  const promptBlock = renderHintPromptBlock(hint);

  return { enabled: true, applied: false, hint, reason: "ok", promptBlock };
}

/**
 * Render the advisory block to be appended to the system prompt.
 * Generic, conservative, anti-pressure copy. NO PII, NO prices, NO promos.
 */
function renderHintPromptBlock(hint: SofiaSalesHint): string {
  const momentPt: Record<SofiaHintMoment, string> = {
    now: "agora, se fizer sentido na conversa",
    after_booking: "somente após confirmar o agendamento",
    post_service: "após o serviço, em uma próxima interação",
    later: "em um momento futuro, não agora",
    never: "não mencionar",
  };
  return (
    "[SOFIA SALES HINT — sugestão comercial advisory]\n" +
    "Use apenas como sugestão comercial. Não force. Não invente promoção. " +
    "Não ofereça se atrapalhar o atendimento principal. Nunca prometa preço, " +
    "disponibilidade ou desconto que não exista.\n" +
    `- Oportunidade: ${hint.opportunity_type}\n` +
    `- Momento sugerido: ${momentPt[hint.suggested_moment]}\n` +
    `- Tom sugerido: ${hint.suggested_tone}\n` +
    (hint.advisory_text ? `- Observação: ${hint.advisory_text}\n` : "") +
    "- Esta é uma sugestão auxiliar. Priorize sempre o pedido real do cliente."
  );
}

export function markSalesHintApplied(
  result: SalesHintsResult,
  ctx: BuildSalesHintsInput["context"],
  tracer?: SofiaTracer,
): SalesHintsResult {
  if (!result.enabled || !result.hint || !result.promptBlock) return result;
  tracer?.emit("sales_hint_applied", {
    shop_id: ctx.shop_id ?? null,
    thread_id: ctx.thread_id ?? null,
    opportunity_type: result.hint.opportunity_type,
    score: result.hint.score,
    confidence: result.hint.confidence,
    suggested_moment: result.hint.suggested_moment,
    should_offer_now: result.hint.should_offer_now,
    reason_code: result.hint.reason_code,
  });
  return { ...result, applied: true };
}
