// Sofia Briefing Validator — PR-007 (validation + observability only)
//
// Responsibility: take a SofiaBriefingV1 produced by the Builder (PR-006) and
// decide whether it is SAFE, COMPLETE and BOUNDED enough to be consumed by the
// LLM in a future PR. This module does NOT inject the briefing into any prompt,
// does NOT change Sofia's behavior, and does NOT change the database.
//
// It produces:
//  - a typed validation result (issues with codes + severity)
//  - a quality score (0–100)
//  - a binary decision `briefing_can_be_used` (still NOT consumed in PR-007)
//
// Logging contract: NEVER log briefing content or PII. Only metadata
// (codes, counts, sizes, durations) is emitted via the tracer.
//
// References:
// - docs/SOFIA_BRIEFING_IMPLEMENTATION.md (PR-007 section)
// - docs/SOFIA_BRIEFING_ENGINE_ARCHITECTURE.md (PR-007 section)
// - docs/SOFIA_TRACE_MODE.md (briefing_validated / briefing_invalid)

import {
  MAX_PROFESSIONALS,
  MAX_SERVICES,
  type SofiaBriefingV1,
  type BriefingSectionSource,
} from "@/lib/sofia-briefing-builder.server";
import type { SofiaTracer } from "@/lib/sofia-trace.server";

// ── Thresholds ───────────────────────────────────────────────────────────────
/** Hard upper bound on estimated tokens before the briefing is rejected. */
export const MAX_BRIEFING_TOKEN_SIZE = 4000;
/** Soft warning threshold for token size. */
export const WARN_BRIEFING_TOKEN_SIZE = 2500;
/** Minimum quality score required to allow LLM consumption. */
export const MIN_SCORE_TO_USE = 70;

// ── Issue model ──────────────────────────────────────────────────────────────
export type BriefingIssueSeverity = "safety" | "error" | "warning";

export type BriefingIssueCode =
  // Safety (any → valid=false, briefing_can_be_used=false)
  | "safety.forbidden_field"
  | "safety.shop_mismatch"
  | "safety.thread_mismatch"
  | "safety.cross_tenant_leak"
  // Structural errors (valid=false)
  | "structure.missing_shop_id"
  | "structure.missing_scope"
  | "structure.inconsistent_version"
  | "structure.invalid_section_shape"
  // Limits
  | "limit.professionals_exceeded"
  | "limit.services_exceeded"
  | "limit.token_size_exceeded"
  // Completeness (warnings; lower score but still usable)
  | "completeness.missing_shop"
  | "completeness.missing_professionals"
  | "completeness.missing_services"
  | "completeness.missing_permissions"
  | "completeness.unknown_source"
  | "completeness.high_token_size";

export interface BriefingIssue {
  code: BriefingIssueCode;
  severity: BriefingIssueSeverity;
  section?: string;
}

export interface SofiaBriefingValidationResult {
  valid: boolean;
  score: number;
  quality_band: "excellent" | "good" | "partial" | "do_not_use";
  briefing_can_be_used: boolean;
  issues: BriefingIssue[];
  issue_codes: BriefingIssueCode[];
  issues_count: number;
  sections_present: string[];
  estimated_token_size: number;
  truncated_sections: string[];
  source_by_section: Record<string, BriefingSectionSource>;
  validation_duration_ms: number;
}

export interface ValidateInput {
  briefing: SofiaBriefingV1;
  expectedShopId?: string | null;
  expectedThreadId?: string | null;
  enabled: boolean;
}

// ── Forbidden field detector ─────────────────────────────────────────────────
// We only check TOP-LEVEL briefing keys + obvious nested shapes the Builder
// might add by mistake in future PRs. Pattern matching is conservative on
// purpose — false positives are preferable to silently leaking PII.
const FORBIDDEN_TOP_LEVEL = new Set<string>([
  "phone",
  "phones",
  "telefone",
  "whatsapp",
  "secret",
  "secrets",
  "token",
  "tokens",
  "api_key",
  "apiKey",
  "system_prompt",
  "ai_system_prompt",
  "prompt",
  "messages",
  "full_message",
  "availability",
  "slots",
  "appointments",
  "payments",
  "financial",
  "revenue",
  "loyalty_balance",
]);

/**
 * Allow-list of known top-level keys produced by the Builder. Anything outside
 * this list triggers a structural warning (and a safety issue if it matches
 * a forbidden name).
 */
const KNOWN_TOP_LEVEL = new Set<string>([
  "version",
  "generated_at",
  "scope",
  "shop",
  "customer",
  "professionals",
  "services",
  "hours",
  "integrations",
  "permissions",
  "meta",
]);

function detectForbiddenKeys(briefing: SofiaBriefingV1): BriefingIssue[] {
  const issues: BriefingIssue[] = [];
  for (const key of Object.keys(briefing as unknown as Record<string, unknown>)) {
    if (FORBIDDEN_TOP_LEVEL.has(key)) {
      issues.push({ code: "safety.forbidden_field", severity: "safety", section: key });
    }
  }
  // Customer sub-shape: only `id` is allowed.
  const customer = briefing.customer as Record<string, unknown> | undefined;
  if (customer) {
    for (const k of Object.keys(customer)) {
      if (k !== "id" && FORBIDDEN_TOP_LEVEL.has(k)) {
        issues.push({
          code: "safety.forbidden_field",
          severity: "safety",
          section: `customer.${k}`,
        });
      }
    }
  }
  return issues;
}

function validateProfessionals(b: SofiaBriefingV1): BriefingIssue[] {
  const issues: BriefingIssue[] = [];
  const p = b.professionals;
  if (!p) return issues;
  if (!Array.isArray(p.items)) {
    issues.push({
      code: "structure.invalid_section_shape",
      severity: "error",
      section: "professionals",
    });
    return issues;
  }
  if (p.items.length > MAX_PROFESSIONALS) {
    issues.push({
      code: "limit.professionals_exceeded",
      severity: "error",
      section: "professionals",
    });
  }
  return issues;
}

function validateServices(b: SofiaBriefingV1): BriefingIssue[] {
  const issues: BriefingIssue[] = [];
  const s = b.services;
  if (!s) return issues;
  if (!Array.isArray(s.items)) {
    issues.push({
      code: "structure.invalid_section_shape",
      severity: "error",
      section: "services",
    });
    return issues;
  }
  if (s.items.length > MAX_SERVICES) {
    issues.push({ code: "limit.services_exceeded", severity: "error", section: "services" });
  }
  return issues;
}

function truncatedSections(b: SofiaBriefingV1): string[] {
  const out: string[] = [];
  if (b.professionals?.truncated) out.push("professionals");
  if (b.services?.truncated) out.push("services");
  return out;
}

function classify(score: number): SofiaBriefingValidationResult["quality_band"] {
  if (score >= 90) return "excellent";
  if (score >= 70) return "good";
  if (score >= 50) return "partial";
  return "do_not_use";
}

/**
 * Pure function — does not emit traces. The chat pipeline is responsible for
 * calling `emitBriefingValidationTrace` after this with the appropriate event.
 */
export function validateSofiaBriefing(input: ValidateInput): SofiaBriefingValidationResult {
  const t0 = Date.now();
  const { briefing, expectedShopId = null, expectedThreadId = null, enabled } = input;
  const issues: BriefingIssue[] = [];

  const meta = briefing.meta;
  const sectionsPresent = meta?.sections_present ?? [];
  const sourceBySection = (meta?.source_by_section ?? {}) as Record<string, BriefingSectionSource>;
  const estimated_token_size = meta?.estimated_token_size ?? 0;

  // ── Structure ──────────────────────────────────────────────────────────────
  if (briefing.version !== "v1") {
    issues.push({ code: "structure.inconsistent_version", severity: "error" });
  }
  if (!briefing.scope) {
    issues.push({ code: "structure.missing_scope", severity: "error" });
  }
  if (!briefing.shop?.id) {
    issues.push({ code: "structure.missing_shop_id", severity: "error", section: "shop" });
  }

  // ── Isolation ──────────────────────────────────────────────────────────────
  if (expectedShopId && briefing.scope?.shop_id && briefing.scope.shop_id !== expectedShopId) {
    issues.push({ code: "safety.shop_mismatch", severity: "safety", section: "scope" });
  }
  if (expectedShopId && briefing.shop?.id && briefing.shop.id !== expectedShopId) {
    issues.push({ code: "safety.shop_mismatch", severity: "safety", section: "shop" });
  }
  if (
    expectedThreadId &&
    briefing.scope?.thread_id &&
    briefing.scope.thread_id !== expectedThreadId
  ) {
    issues.push({ code: "safety.thread_mismatch", severity: "safety", section: "scope" });
  }

  // ── Safety: forbidden fields ───────────────────────────────────────────────
  issues.push(...detectForbiddenKeys(briefing));

  // ── Limits / shapes ────────────────────────────────────────────────────────
  issues.push(...validateProfessionals(briefing));
  issues.push(...validateServices(briefing));
  if (estimated_token_size > MAX_BRIEFING_TOKEN_SIZE) {
    issues.push({ code: "limit.token_size_exceeded", severity: "error" });
  } else if (estimated_token_size > WARN_BRIEFING_TOKEN_SIZE) {
    issues.push({ code: "completeness.high_token_size", severity: "warning" });
  }

  // ── Completeness (warnings only) ───────────────────────────────────────────
  if (!briefing.shop) {
    issues.push({ code: "completeness.missing_shop", severity: "warning", section: "shop" });
  }
  if (!briefing.professionals) {
    issues.push({
      code: "completeness.missing_professionals",
      severity: "warning",
      section: "professionals",
    });
  }
  if (!briefing.services) {
    issues.push({
      code: "completeness.missing_services",
      severity: "warning",
      section: "services",
    });
  }
  if (!briefing.permissions) {
    issues.push({
      code: "completeness.missing_permissions",
      severity: "warning",
      section: "permissions",
    });
  }
  for (const [name, src] of Object.entries(sourceBySection)) {
    if (src === "unavailable" || src === "disabled") {
      issues.push({ code: "completeness.unknown_source", severity: "warning", section: name });
    }
  }
  for (const key of Object.keys(briefing as unknown as Record<string, unknown>)) {
    if (!KNOWN_TOP_LEVEL.has(key) && !FORBIDDEN_TOP_LEVEL.has(key)) {
      issues.push({ code: "structure.invalid_section_shape", severity: "warning", section: key });
    }
  }

  // ── Score ──────────────────────────────────────────────────────────────────
  // Weighted by completeness presence; clipped to [0,100]. Safety/error issues
  // collapse the score to 0 by short-circuiting later in valid/usable logic.
  let score = 0;
  if (briefing.shop) score += 20;
  if (briefing.professionals) score += 20;
  if (briefing.services) score += 20;
  if (briefing.permissions) score += 15;
  if (briefing.scope) score += 10;
  if (briefing.customer) score += 5;
  if (estimated_token_size > 0 && estimated_token_size <= WARN_BRIEFING_TOKEN_SIZE) score += 10;
  else if (
    estimated_token_size > WARN_BRIEFING_TOKEN_SIZE &&
    estimated_token_size <= MAX_BRIEFING_TOKEN_SIZE
  )
    score += 5;

  // Penalties.
  const warnCount = issues.filter((i) => i.severity === "warning").length;
  score -= Math.min(20, warnCount * 3);
  score = Math.max(0, Math.min(100, score));

  const hasSafety = issues.some((i) => i.severity === "safety");
  const hasError = issues.some((i) => i.severity === "error");
  const valid = enabled && !hasSafety && !hasError;
  // Decision gate — calculated but NOT consumed in PR-007.
  const briefing_can_be_used = valid && score >= MIN_SCORE_TO_USE;
  const finalScore = hasSafety || hasError ? 0 : score;

  const result: SofiaBriefingValidationResult = {
    valid,
    score: finalScore,
    quality_band: classify(finalScore),
    briefing_can_be_used,
    issues,
    issue_codes: issues.map((i) => i.code),
    issues_count: issues.length,
    sections_present: sectionsPresent,
    estimated_token_size,
    truncated_sections: truncatedSections(briefing),
    source_by_section: sourceBySection,
    validation_duration_ms: Date.now() - t0,
  };

  return result;
}

/**
 * Emits the appropriate trace event for a validation result.
 * NEVER logs briefing content — only metadata listed in the trace schema.
 */
export function emitBriefingValidationTrace(
  tracer: SofiaTracer | undefined,
  result: SofiaBriefingValidationResult,
): void {
  if (!tracer) return;
  const payload = {
    valid: result.valid,
    score: result.score,
    quality_band: result.quality_band,
    briefing_can_be_used: result.briefing_can_be_used,
    issues_count: result.issues_count,
    issue_codes: result.issue_codes,
    sections_present: result.sections_present,
    estimated_token_size: result.estimated_token_size,
    truncated_sections: result.truncated_sections,
    source_by_section: result.source_by_section,
    validation_duration_ms: result.validation_duration_ms,
  };
  if (result.valid) {
    tracer.emit("briefing_validated", payload);
  } else {
    tracer.emit("briefing_invalid", payload);
  }
}
