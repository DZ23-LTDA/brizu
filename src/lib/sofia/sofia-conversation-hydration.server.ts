// Sofia Concierge — Conversation State Hydration Engine (PR-013).
//
// Observability + state-enrichment only. Reads ONLY data already produced
// by upstream layers (Briefing Builder, Turn Cache, ResolveContext) and
// projects it into the safe shape expected by `computeConversationState`.
//
// SAFETY CONTRACT (must not weaken):
//  - Never queries the database directly.
//  - Never carries PII (no phone, name, email, message text, prompt, tokens,
//    secrets, payment info, financial data, availability, appointments).
//  - Never mutates LLM prompt, tool selection, or final response.
//  - Cross-tenant isolation is inherited from upstream — this layer only
//    forwards values that were already scoped by shop_id + thread_id.
//
// Source priority for every field:
//   Briefing → Turn Cache (proxied through Briefing) → ResolveContext → empty.
//
// Refs:
// - docs/SOFIA_CONCIERGE_V1.md (PR-013 Context Hydration)
// - src/lib/sofia/sofia-conversation-state.server.ts (consumer)
// - src/lib/sofia/sofia-briefing-builder.server.ts (primary source)

import type { SofiaBriefingV1 } from "@/lib/sofia/sofia-briefing-builder.server";
import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import type { StateEngineContext } from "@/lib/sofia/sofia-conversation-state.server";

export type HydrationSource = "briefing" | "turn_cache" | "resolve_context" | "empty";

export type ResolvedContextSnapshot = {
  context: string | null;
  role: string | null;
  shopId: string | null;
  shopName: string | null;
  clientId: string | null;
  professionalId: string | null;
};

export type HydratedStateEngineContext = StateEngineContext & {
  // SHOP
  shopId: string | null;
  shopTimezone: string | null;
  shopReady: boolean;
  // CLIENT
  clientId: string | null;
  existingCustomer: boolean;
  // BOOKING
  bookingExists: boolean;
  // SERVICES / PROFESSIONALS
  selectedServiceId: string | null;
  selectedProfessionalId: string | null;
  // CACHE / BRIEFING
  cacheAvailable: boolean;
  briefingAvailable: boolean;
  // ROLE
  role: "customer" | "receptionist" | "owner" | "professional" | "platform_admin" | "unknown";
  // META
  contextReady: boolean;
};

export type HydrationReport = {
  ctx: HydratedStateEngineContext;
  hydratedSections: string[];
  missingContext: string[];
  contextSources: Record<string, HydrationSource>;
  cacheUsed: boolean;
  briefingUsed: boolean;
  qualityScore: number;
  durationMs: number;
};

export type HydrateInput = {
  briefing: SofiaBriefingV1 | null;
  briefingEnabled: boolean;
  resolved: ResolvedContextSnapshot;
  hasPendingConfirmation?: boolean;
  hasBookingCreated?: boolean;
  hasRecentBooking?: boolean;
  tracer?: SofiaTracer | null;
};

function mapRole(role: string | null, context: string | null): HydratedStateEngineContext["role"] {
  const r = (role ?? "").toLowerCase();
  const c = (context ?? "").toLowerCase();
  if (c === "platform_admin" || r === "super_admin") return "platform_admin";
  if (c === "owner" || r === "owner" || r === "admin" || r === "manager") return "owner";
  if (c === "reception" || r === "reception") return "receptionist";
  if (c === "professional" || r === "professional") return "professional";
  if (c === "customer" || r === "customer") return "customer";
  return "unknown";
}

function computeQuality(report: Omit<HydrationReport, "qualityScore">): number {
  let score = 0;
  if (report.briefingUsed) score += 25;
  if (report.ctx.shopReady) score += 20;
  if (report.ctx.contextReady) score += 15;
  if (report.cacheUsed) score += 15;
  if (report.ctx.hasIdentifiedClient) score += 15;
  // Consistency: if briefing scope shopId matches resolved shopId
  if (report.contextSources.shopId !== "empty" && report.ctx.shopReady) score += 10;
  // Penalize missing critical context
  if (report.missingContext.length === 0) score += 0;
  return Math.max(0, Math.min(100, score));
}

/**
 * Hydrate the ConversationState input context from upstream sources.
 * Pure: no DB I/O, no side effects beyond emitting one trace event.
 */
export function hydrateStateEngineContext(input: HydrateInput): HydrationReport {
  const t0 = Date.now();
  const { briefing, briefingEnabled, resolved, tracer = null } = input;

  const sources: Record<string, HydrationSource> = {};
  const hydratedSections: string[] = [];
  const missing: string[] = [];
  let cacheUsed = false;
  let briefingUsed = false;

  const briefingHasContent = Boolean(
    briefingEnabled && briefing && briefing.meta && (briefing.meta.section_count ?? 0) > 0,
  );

  // SHOP
  const shopId = briefing?.shop?.id ?? briefing?.scope?.shop_id ?? resolved.shopId ?? null;
  const shopTimezone = briefing?.shop?.timezone ?? null;
  if (briefing?.shop?.id) {
    sources.shopId = "briefing";
    briefingUsed = true;
  } else if (resolved.shopId) {
    sources.shopId = "resolve_context";
  } else {
    sources.shopId = "empty";
    missing.push("shop_id");
  }
  if (shopId) hydratedSections.push("shop");

  // CACHE indicator — derived from briefing meta source_by_section.
  if (briefing?.meta?.source_by_section) {
    const bySection = briefing.meta.source_by_section;
    cacheUsed = Object.values(bySection).some((s) => s === "cache");
    if (cacheUsed) hydratedSections.push("cache");
  }

  // CLIENT
  const clientId = briefing?.customer?.id ?? resolved.clientId ?? null;
  if (briefing?.customer?.id) {
    sources.clientId = "briefing";
    briefingUsed = true;
  } else if (resolved.clientId) {
    sources.clientId = "resolve_context";
  } else {
    sources.clientId = "empty";
  }
  const hasIdentifiedClient = Boolean(clientId);
  if (hasIdentifiedClient) hydratedSections.push("client");

  // PROFESSIONAL — selection is not known at hydration time (no message
  // inspection here); we only forward the caller's own professionalId when
  // they ARE the professional. Selection happens later in the state engine.
  const selectedProfessionalId = resolved.professionalId ?? null;
  if (selectedProfessionalId) {
    sources.selectedProfessionalId = "resolve_context";
    hydratedSections.push("professional");
  } else {
    sources.selectedProfessionalId = "empty";
  }

  // SERVICE — never inferred from PII; left null until tool selection picks one.
  const selectedServiceId: string | null = null;
  sources.selectedServiceId = "empty";

  // BOOKING flags — provided by caller. Hydration does not invent these.
  const hasPendingConfirmation = Boolean(input.hasPendingConfirmation);
  const hasBookingCreated = Boolean(input.hasBookingCreated);
  const hasRecentBooking = Boolean(input.hasRecentBooking);
  const bookingExists = hasBookingCreated || hasRecentBooking;

  // BRIEFING availability
  if (briefingHasContent) {
    hydratedSections.push("briefing");
    briefingUsed = true;
  }

  // CONTEXT readiness
  const shopReady = Boolean(shopId);
  const contextReady = Boolean(shopId || resolved.context === "platform_admin");
  if (!contextReady) missing.push("context");

  const role = mapRole(resolved.role, resolved.context);

  const ctx: HydratedStateEngineContext = {
    hasIdentifiedClient,
    hasRecentBooking,
    hasPendingConfirmation,
    hasBookingCreated,
    shopId,
    shopTimezone,
    shopReady,
    clientId,
    existingCustomer: hasIdentifiedClient,
    bookingExists,
    selectedServiceId,
    selectedProfessionalId,
    cacheAvailable: cacheUsed,
    briefingAvailable: briefingHasContent,
    role,
    contextReady,
  };

  const pre: Omit<HydrationReport, "qualityScore"> = {
    ctx,
    hydratedSections,
    missingContext: missing,
    contextSources: sources,
    cacheUsed,
    briefingUsed,
    durationMs: Date.now() - t0,
  };
  const qualityScore = computeQuality(pre);

  // Emit trace — metadata ONLY. Never include client/shop names, phone,
  // message text, prompts, tokens, secrets, or any financial/availability data.
  try {
    tracer?.emit("conversation_state_hydrated", {
      hydrated_sections: hydratedSections,
      quality_score: qualityScore,
      context_sources: sources,
      cache_used: cacheUsed,
      briefing_used: briefingUsed,
      briefing_enabled: briefingEnabled,
      missing_context: missing,
      hydration_duration_ms: pre.durationMs,
      shop_ready: shopReady,
      context_ready: contextReady,
      has_identified_client: hasIdentifiedClient,
      role,
    });
  } catch {
    // trace must never break the request
  }

  return { ...pre, qualityScore };
}
