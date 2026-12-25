// Sofia Prompt Assembler — PR-008 (SHADOW MODE)
//
// Responsibility: assemble a compact, safe representation of a validated
// SofiaBriefingV1 suitable for injection into the LLM system prompt. In PR-008
// the assembled block is NEVER sent to the LLM and its contents are NEVER
// logged — we only emit metadata (size, sections, truncation, reason).
//
// Gating contract:
//   - SOFIA_BRIEFING_ENABLED must be true (builder ran)
//   - SOFIA_BRIEFING_SHADOW_PROMPT must be true
//   - validation.briefing_can_be_used must be true
// Any failure short-circuits and returns `{ assembled: false, reason }`.
//
// References:
// - docs/SOFIA_BRIEFING_IMPLEMENTATION.md (PR-008)
// - docs/SOFIA_BRIEFING_ENGINE_ARCHITECTURE.md (PR-008)
// - docs/SOFIA_TRACE_MODE.md (briefing_prompt_shadow_*)

import type { SofiaBriefingV1 } from "@/lib/sofia/sofia-briefing-builder.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type { SofiaBriefingValidationResult } from "@/lib/sofia/sofia-briefing-validator.server";
import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";

// ── Limits ───────────────────────────────────────────────────────────────────
// ── Limits (shadow mode — PR-008) ────────────────────────────────────────────
const SHADOW_MAX_TOKENS = 1500;
const SHADOW_MAX_CHARS = SHADOW_MAX_TOKENS * 4;
const SHADOW_MAX_PROFESSIONALS = 10;
const SHADOW_MAX_SERVICES = 20;

// ── Limits (injection mode — PR-009) ─────────────────────────────────────────
const INJECT_MAX_TOKENS = 1200;
const INJECT_MAX_CHARS = 5000;
const INJECT_MIN_SCORE = 70;

// Safety preface — instructs the LLM that the briefing is auxiliary context
// only, never a substitute for live tool calls on sensitive operations.
const INJECTION_SAFETY_PREFACE =
  "Use este briefing apenas como contexto estável. Para disponibilidade, " +
  "agendamento, pagamento e qualquer ação sensível, use as tools server-side " +
  "obrigatórias.";

interface ShadowPromptResult {
  enabled: boolean;
  assembled: boolean;
  estimatedTokens: number;
  charCount: number;
  sectionCount: number;
  truncated: boolean;
  reason: string;
}

interface AssembleInput {
  briefing: SofiaBriefingV1;
  validation: SofiaBriefingValidationResult;
  briefingEnabled: boolean;
  tracer?: SofiaTracer;
}

function isShadowPromptEnabled(): boolean {
  return (lerAmbiente("SOFIA_BRIEFING_SHADOW_PROMPT") ?? "").toLowerCase() === "true";
}

function isInjectPromptEnabled(): boolean {
  return (lerAmbiente("SOFIA_BRIEFING_INJECT_PROMPT") ?? "").toLowerCase() === "true";
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function emptyResult(enabled: boolean, reason: string): ShadowPromptResult {
  return {
    enabled,
    assembled: false,
    estimatedTokens: 0,
    charCount: 0,
    sectionCount: 0,
    truncated: false,
    reason,
  };
}

/**
 * Build the compact shadow block. Only safe, stable fields are included.
 * Forbidden categories (phone, secrets, messages, payments, availability,
 * slots, appointments, financial, loyalty balance) are NEVER read here.
 */
function buildCompactBlock(b: SofiaBriefingV1): {
  text: string;
  sectionCount: number;
  truncated: boolean;
} {
  const lines: string[] = [];
  let sectionCount = 0;
  let truncated = false;

  // Shop
  if (b.shop?.id) {
    sectionCount += 1;
    const parts = [`id=${b.shop.id}`];
    if (b.shop.name) parts.push(`name=${b.shop.name}`);
    if (b.shop.timezone) parts.push(`tz=${b.shop.timezone}`);
    lines.push(`SHOP: ${parts.join(" | ")}`);
  }

  // Scope / persona / context
  if (b.scope) {
    sectionCount += 1;
    const parts: string[] = [];
    if (b.scope.context) parts.push(`context=${b.scope.context}`);
    if (b.scope.role) parts.push(`role=${b.scope.role}`);
    lines.push(`SCOPE: ${parts.join(" | ") || "(none)"}`);
  }

  // Professionals
  if (b.professionals?.items?.length) {
    sectionCount += 1;
    const items = b.professionals.items.slice(0, SHADOW_MAX_PROFESSIONALS);
    if (b.professionals.items.length > SHADOW_MAX_PROFESSIONALS) truncated = true;
    lines.push(`PROFESSIONALS (${items.length}/${b.professionals.total}):`);
    for (const p of items) {
      const spec = p.specialty ? ` [${p.specialty}]` : "";
      lines.push(`  - ${p.id} ${p.name ?? "?"}${spec}`);
    }
    if (b.professionals.truncated) truncated = true;
  }

  // Services
  if (b.services?.items?.length) {
    sectionCount += 1;
    const items = b.services.items.slice(0, SHADOW_MAX_SERVICES);
    if (b.services.items.length > SHADOW_MAX_SERVICES) truncated = true;
    lines.push(`SERVICES (${items.length}/${b.services.total}):`);
    for (const s of items) {
      const dur = s.duration_minutes != null ? `${s.duration_minutes}min` : "?";
      const valor = s.price != null ? `R$${s.price}` : "?";
      const price =
        s.preco_tipo === "a_combinar"
          ? "a combinar"
          : s.preco_tipo === "a_partir_de"
            ? `a partir de ${valor}`
            : valor;
      lines.push(`  - ${s.id} ${s.name ?? "?"} (${dur}, ${price})`);
    }
    if (b.services.truncated) truncated = true;
  }

  // Permissions
  if (b.permissions) {
    sectionCount += 1;
    const flags = Object.entries(b.permissions)
      .filter(([, v]) => v === true)
      .map(([k]) => k);
    lines.push(`PERMISSIONS: ${flags.join(", ") || "(none)"}`);
  }

  // Source/availability map
  if (b.meta?.source_by_section) {
    sectionCount += 1;
    const pairs = Object.entries(b.meta.source_by_section).map(([k, v]) => `${k}=${v}`);
    lines.push(`SOURCES: ${pairs.join(", ")}`);
  }

  return { text: lines.join("\n"), sectionCount, truncated };
}

export function assembleShadowPrompt(input: AssembleInput): ShadowPromptResult {
  const { briefing, validation, briefingEnabled, tracer } = input;
  const shadowEnabled = isShadowPromptEnabled();

  // Gate 1: must be enabled.
  if (!briefingEnabled || !shadowEnabled) {
    const reason = !briefingEnabled ? "briefing_disabled" : "shadow_flag_off";
    tracer?.emit("briefing_prompt_shadow_skipped", {
      enabled: shadowEnabled,
      reason,
      validation_valid: validation.valid,
      quality_score: validation.score,
    });
    return emptyResult(shadowEnabled, reason);
  }

  tracer?.emit("briefing_prompt_shadow_started", {
    enabled: true,
    validation_valid: validation.valid,
    quality_score: validation.score,
  });

  // Gate 2: validation must permit usage.
  if (!validation.briefing_can_be_used) {
    const reason = !validation.valid ? "briefing_invalid" : "score_below_threshold";
    tracer?.emit("briefing_prompt_shadow_skipped", {
      enabled: true,
      reason,
      validation_valid: validation.valid,
      quality_score: validation.score,
    });
    return emptyResult(true, reason);
  }

  // Build compact block (safe fields only).
  const built = buildCompactBlock(briefing);
  const { sectionCount } = built;
  let text = built.text;
  let truncated = built.truncated;
  let charCount = text.length;

  // Hard char-limit truncation.
  if (charCount > SHADOW_MAX_CHARS) {
    text = text.slice(0, SHADOW_MAX_CHARS);
    charCount = text.length;
    truncated = true;
  }

  const estimatedTokens = estimateTokens(text);
  let reason = "ok";
  if (estimatedTokens > SHADOW_MAX_TOKENS) {
    // Should not happen after char clamp, but guard anyway.
    truncated = true;
    reason = "token_limit_exceeded";
  } else if (truncated) {
    reason = "truncated_by_limits";
  }

  tracer?.emit("briefing_prompt_shadow_built", {
    enabled: true,
    assembled: true,
    estimated_tokens: estimatedTokens,
    char_count: charCount,
    section_count: sectionCount,
    truncated,
    reason,
    quality_score: validation.score,
    validation_valid: validation.valid,
  });

  // NOTE: `text` is intentionally NOT returned. PR-008 is shadow-only —
  // the assembled prompt block is never injected into the LLM and never
  // logged. PR-009 will expose it through a guarded path.
  return {
    enabled: true,
    assembled: true,
    estimatedTokens,
    charCount,
    sectionCount,
    truncated,
    reason,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// PR-009 — Briefing Injection Controlled Rollout
// ─────────────────────────────────────────────────────────────────────────────
//
// Gating contract (ALL must be true to inject):
//   - SOFIA_BRIEFING_ENABLED=true
//   - SOFIA_BRIEFING_INJECT_PROMPT=true
//   - validation.briefing_can_be_used === true
//   - validation.score >= INJECT_MIN_SCORE (70)
//   - no safety issues
//   - estimated tokens <= INJECT_MAX_TOKENS
//
// When the flag is OFF the function returns { injected: false, text: null }
// and the LLM prompt is byte-identical to PR-008.

interface InjectionPromptResult {
  injected: boolean;
  text: string | null;
  reason: string;
  estimatedTokens: number;
  charCount: number;
  sectionCount: number;
  truncated: boolean;
  qualityScore: number;
  flagsState: {
    briefingEnabled: boolean;
    injectEnabled: boolean;
  };
}

function emptyInjection(
  reason: string,
  validation: SofiaBriefingValidationResult,
  flagsState: InjectionPromptResult["flagsState"],
): InjectionPromptResult {
  return {
    injected: false,
    text: null,
    reason,
    estimatedTokens: 0,
    charCount: 0,
    sectionCount: 0,
    truncated: false,
    qualityScore: validation.score,
    flagsState,
  };
}

export function assembleInjectionPrompt(input: AssembleInput): InjectionPromptResult {
  const { briefing, validation, briefingEnabled, tracer } = input;
  const injectEnabled = isInjectPromptEnabled();
  const flagsState = { briefingEnabled, injectEnabled };

  // Gate 1: flags
  if (!briefingEnabled || !injectEnabled) {
    const reason = !briefingEnabled ? "briefing_disabled" : "inject_flag_off";
    tracer?.emit("briefing_injection_skipped", {
      injected: false,
      reason,
      flags_state: flagsState,
      quality_score: validation.score,
    });
    return emptyInjection(reason, validation, flagsState);
  }

  tracer?.emit("briefing_injection_started", {
    flags_state: flagsState,
    quality_score: validation.score,
    validation_valid: validation.valid,
  });

  // Gate 2: validation gate
  if (!validation.briefing_can_be_used) {
    const reason = !validation.valid ? "briefing_invalid" : "gate_blocked";
    tracer?.emit("briefing_injection_skipped", {
      injected: false,
      reason,
      flags_state: flagsState,
      quality_score: validation.score,
    });
    return emptyInjection(reason, validation, flagsState);
  }

  // Gate 3: minimum score
  if (validation.score < INJECT_MIN_SCORE) {
    tracer?.emit("briefing_injection_skipped", {
      injected: false,
      reason: "score_below_threshold",
      flags_state: flagsState,
      quality_score: validation.score,
    });
    return emptyInjection("score_below_threshold", validation, flagsState);
  }

  // Build safe compact block (reuses shadow builder — same allow-list).
  const built = buildCompactBlock(briefing);
  let body = built.text;
  let truncated = built.truncated;

  // Char clamp
  if (body.length > INJECT_MAX_CHARS) {
    body = body.slice(0, INJECT_MAX_CHARS);
    truncated = true;
  }

  const fullText = `[SOFIA BRIEFING — contexto auxiliar]\n${INJECTION_SAFETY_PREFACE}\n\n${body}`;
  const estimatedTokens = estimateTokens(fullText);

  // Gate 4: hard token ceiling — skip rather than risk overflow.
  if (estimatedTokens > INJECT_MAX_TOKENS) {
    tracer?.emit("briefing_injection_skipped", {
      injected: false,
      reason: "token_limit_exceeded",
      estimated_tokens: estimatedTokens,
      char_count: fullText.length,
      sections_count: built.sectionCount,
      truncated: true,
      flags_state: flagsState,
      quality_score: validation.score,
    });
    return emptyInjection("token_limit_exceeded", validation, flagsState);
  }

  const reason = truncated ? "truncated_by_limits" : "ok";
  tracer?.emit("briefing_injection_applied", {
    injected: true,
    reason,
    estimated_tokens: estimatedTokens,
    char_count: fullText.length,
    sections_count: built.sectionCount,
    truncated,
    flags_state: flagsState,
    quality_score: validation.score,
  });

  return {
    injected: true,
    text: fullText,
    reason,
    estimatedTokens,
    charCount: fullText.length,
    sectionCount: built.sectionCount,
    truncated,
    qualityScore: validation.score,
    flagsState,
  };
}
