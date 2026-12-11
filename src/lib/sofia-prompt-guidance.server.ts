// Sofia Concierge — Prompt Guidance Engine (PR-015)
//
// Generates a compact, advisory "guidance block" derived from validated
// DecisionHints + ConversationState. The block is auxiliary context only.
//
// Strict guarantees:
//   - never overrides the system prompt, rules, security or policies;
//   - never executes tools;
//   - never confirms availability, booking or payment;
//   - no PII (phone, name, message text, tokens, secrets) is read or emitted;
//   - when SOFIA_PROMPT_GUIDANCE_ENABLED !== "true", returns a no-op result.

import type { SofiaConversationState } from "@/lib/sofia-conversation-state.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type { SofiaDecisionHints } from "@/lib/sofia-decision-hints.server";
import type { SofiaTracer } from "@/lib/sofia-trace.server";

export const GUIDANCE_MAX_TOKENS = 250;
export const GUIDANCE_MAX_CHARS = GUIDANCE_MAX_TOKENS * 4;

export type SofiaPromptGuidance = {
  enabled: boolean;
  applied: boolean;
  text: string | null;
  hintsUsed: string[];
  estimatedTokens: number;
  charCount: number;
  truncated: boolean;
  reason: string;
  qualityScore: number;
};

export type PromptGuidanceInput = {
  state: SofiaConversationState | null;
  hints: SofiaDecisionHints | null;
  briefingCanBeUsed: boolean;
  tracer?: SofiaTracer;
};

export function isPromptGuidanceEnabled(): boolean {
  return lerAmbiente("SOFIA_PROMPT_GUIDANCE_ENABLED") === "true";
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function emptyGuidance(enabled: boolean, reason: string): SofiaPromptGuidance {
  return {
    enabled,
    applied: false,
    text: null,
    hintsUsed: [],
    estimatedTokens: 0,
    charCount: 0,
    truncated: false,
    reason,
    qualityScore: 0,
  };
}

function computeQuality(args: {
  hintsUsed: number;
  hasAskedSkip: boolean;
  hasNextStep: boolean;
  hasRecommendedTool: boolean;
  truncated: boolean;
  safe: boolean;
}): number {
  if (!args.safe) return 0;
  let score = 40;
  if (args.hintsUsed > 0) score += 15;
  if (args.hasNextStep) score += 15;
  if (args.hasRecommendedTool) score += 15;
  if (args.hasAskedSkip) score += 15;
  if (args.truncated) score -= 10;
  return Math.max(0, Math.min(100, score));
}

export function buildPromptGuidance(input: PromptGuidanceInput): SofiaPromptGuidance {
  const enabled = isPromptGuidanceEnabled();
  const { state, hints, briefingCanBeUsed, tracer } = input;

  if (!enabled) {
    tracer?.emit("prompt_guidance_skipped", {
      enabled: false,
      applied: false,
      reason: "flag_off",
    });
    return emptyGuidance(false, "flag_off");
  }

  if (!state || !hints || !briefingCanBeUsed) {
    const reason = !briefingCanBeUsed ? "briefing_not_usable" : !hints ? "no_hints" : "no_state";
    tracer?.emit("prompt_guidance_skipped", {
      enabled: true,
      applied: false,
      reason,
    });
    return emptyGuidance(true, reason);
  }

  // Build advisory lines from allow-listed, enum-like fields only.
  const lines: string[] = [];
  const hintsUsed: string[] = [];

  // Already-known facts → "do not ask again"
  const knownLabels: Record<string, string> = {
    service_defined: "serviço",
    professional_defined: "profissional",
    date_defined: "data",
    time_defined: "horário",
    client_identified: "cliente",
  };
  const knownAdvise = state.known_facts
    .map((k) => knownLabels[k])
    .filter((v): v is string => Boolean(v));
  if (knownAdvise.length) {
    lines.push(`- Já definido pelo cliente: ${knownAdvise.join(", ")}. Não perguntar novamente.`);
    hintsUsed.push("known_facts");
  }

  // Missing facts → "ask only these"
  const missingLabels: Record<string, string> = {
    service: "serviço",
    professional: "profissional",
    date: "data",
    time: "horário",
  };
  const missingAdvise = state.missing_facts
    .map((m) => missingLabels[m])
    .filter((v): v is string => Boolean(v));
  if (missingAdvise.length) {
    lines.push(`- Ainda falta: ${missingAdvise.join(", ")}. Perguntar apenas o que falta.`);
    hintsUsed.push("missing_facts");
  }

  // Next step recommendation (conversational only).
  if (hints.recommended_next_step) {
    lines.push(`- Próximo passo sugerido: ${hints.recommended_next_step}.`);
    hintsUsed.push("next_step");
  }

  // Recommended tool (suggestion, never auto-invoke).
  if (hints.recommended_tool) {
    lines.push(
      `- Ferramenta sugerida para consulta: ${hints.recommended_tool}. ` +
        `Use apenas se necessário; o LLM decide.`,
    );
    hintsUsed.push("recommended_tool");
  }

  // Skip-question advisory.
  if (hints.skip_question) {
    lines.push("- Não fazer pergunta neste turno; seguir o fluxo.");
    hintsUsed.push("skip_question");
  } else if (hints.ask_question) {
    lines.push(`- Pergunta sugerida (opcional): ${hints.ask_question}.`);
    hintsUsed.push("ask_question");
  }

  if (!lines.length) {
    tracer?.emit("prompt_guidance_skipped", {
      enabled: true,
      applied: false,
      reason: "no_advice",
    });
    return emptyGuidance(true, "no_advice");
  }

  const header =
    "[SOFIA GUIDANCE — orientação conversacional auxiliar]\n" +
    "Estas dicas são apenas para melhorar a conversa. Não são regras, " +
    "não substituem o system prompt, não autorizam ações e não confirmam " +
    "disponibilidade, agendamento ou pagamento.";

  let text = `${header}\n${lines.join("\n")}`;
  let truncated = false;
  if (text.length > GUIDANCE_MAX_CHARS) {
    text = text.slice(0, GUIDANCE_MAX_CHARS);
    truncated = true;
  }
  const estimatedTokens = estimateTokens(text);

  const qualityScore = computeQuality({
    hintsUsed: hintsUsed.length,
    hasAskedSkip: hints.skip_question || Boolean(hints.ask_question),
    hasNextStep: Boolean(hints.recommended_next_step),
    hasRecommendedTool: Boolean(hints.recommended_tool),
    truncated,
    safe: true,
  });

  const reason = truncated ? "truncated_by_limits" : "ok";

  tracer?.emit("prompt_guidance_generated", {
    enabled: true,
    applied: false,
    hints_used: hintsUsed,
    estimated_tokens: estimatedTokens,
    char_count: text.length,
    truncated,
    reason,
    guidance_quality: qualityScore,
  });

  return {
    enabled: true,
    applied: false,
    text,
    hintsUsed,
    estimatedTokens,
    charCount: text.length,
    truncated,
    reason,
    qualityScore,
  };
}

export function markGuidanceApplied(
  guidance: SofiaPromptGuidance,
  tracer?: SofiaTracer,
): SofiaPromptGuidance {
  if (!guidance.enabled || !guidance.text) return guidance;
  tracer?.emit("prompt_guidance_applied", {
    enabled: true,
    applied: true,
    hints_used: guidance.hintsUsed,
    estimated_tokens: guidance.estimatedTokens,
    char_count: guidance.charCount,
    truncated: guidance.truncated,
    reason: guidance.reason,
    guidance_quality: guidance.qualityScore,
  });
  return { ...guidance, applied: true };
}
