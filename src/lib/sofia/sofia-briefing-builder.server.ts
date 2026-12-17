// Sofia Briefing Builder — PR-006 (populated, but still NOT consumed by the LLM)
//
// Responsibility: when SOFIA_BRIEFING_ENABLED=true, assemble a deterministic
// briefing of STABLE, SAFE data (shop basics, professionals, services) using
// the Turn Cache. The result is emitted as a trace event (`briefing_built`)
// but is NOT injected into the LLM context yet — that is reserved for PR-007.
//
// SAFETY CONTRACT (do not weaken without security review):
//  - Never include dynamic data (availability, slots, appointments, payments,
//    loyalty balances, blocks, financial).
//  - Never include secrets, tokens, prompts, full phone numbers, or any
//    cross-tenant data.
//  - Scope is always (shop_id, thread_id). When either is missing, fields are
//    marked as `unavailable`.
//  - Lists are capped (professionals=20, services=50) with a `truncated` flag
//    and the original `total` count.
//
// References:
// - docs/SOFIA_BRIEFING_ENGINE_ARCHITECTURE.md
// - docs/SOFIA_BRIEFING_IMPLEMENTATION.md

import type { SupabaseClient } from "@supabase/supabase-js";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type { Database } from "@/integrations/supabase/types-helpers";
import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import type { SofiaCacheMetrics } from "@/lib/sofia/sofia-cache-metrics.server";
import { getOrLoad as turnCacheGetOrLoad } from "@/lib/sofia/sofia-turn-cache.server";

export type SofiaContextRole =
  | "customer"
  | "professional"
  | "reception"
  | "owner"
  | "platform_admin";

export const MAX_PROFESSIONALS = 20;
export const MAX_SERVICES = 50;

export type BriefingSectionSource = "cache" | "live" | "unavailable" | "disabled";

export interface BriefingProfessional {
  id: string;
  name: string | null;
  specialty: string | null;
  active: boolean | null;
}

export interface BriefingService {
  id: string;
  name: string | null;
  duration_minutes: number | null;
  price: number | null;
  active: boolean | null;
}

export interface SofiaBriefingV1 {
  version: "v1";
  generated_at: string;
  scope?: {
    shop_id?: string | null;
    thread_id?: string | null;
    user_id?: string | null;
    context?: SofiaContextRole;
    role?: string | null;
  };
  shop?: {
    id?: string;
    name?: string | null;
    timezone?: string | null;
  };
  customer?: {
    id?: string | null;
  };
  professionals?: {
    items: ReadonlyArray<BriefingProfessional>;
    total: number;
    truncated: boolean;
  };
  services?: {
    items: ReadonlyArray<BriefingService>;
    total: number;
    truncated: boolean;
  };
  hours?: Record<string, unknown>;
  integrations?: Record<string, unknown>;
  permissions?: Record<string, boolean>;
  meta?: {
    sections_present: string[];
    section_count: number;
    source_by_section: Record<string, BriefingSectionSource>;
    estimated_token_size: number;
  };
}

export interface BriefingBuildInput {
  shopId: string | null;
  threadId: string | null;
  userId: string | null;
  context: SofiaContextRole;
  role?: string | null;
  shopName?: string | null;
  clientId?: string | null;
  professionalId?: string | null;
  supabase?: SupabaseClient<Database> | null;
  tracer?: SofiaTracer;
  metrics?: SofiaCacheMetrics | null;
}

export interface BriefingBuildResult {
  briefing: SofiaBriefingV1;
  enabled: boolean;
  duration_ms: number;
}

/** Returns true when SOFIA_BRIEFING_ENABLED is explicitly set to "true". */
function isBriefingEnabled(): boolean {
  return (lerAmbiente("SOFIA_BRIEFING_ENABLED") ?? "").toLowerCase() === "true";
}

function emptyBriefing(): SofiaBriefingV1 {
  return { version: "v1", generated_at: new Date().toISOString() };
}

/** ~4 chars per token — coarse heuristic for observability only. */
function estimateTokens(b: SofiaBriefingV1): number {
  try {
    return Math.ceil(JSON.stringify(b).length / 4);
  } catch {
    return 0;
  }
}

type LoadOutcome<T> = { value: T; source: BriefingSectionSource };

async function safeLoad<T>(
  loader: () => Promise<T>,
  fallback: T,
  source: BriefingSectionSource = "live",
): Promise<LoadOutcome<T>> {
  try {
    return { value: await loader(), source };
  } catch {
    return { value: fallback, source: "unavailable" };
  }
}

/**
 * Build the briefing. When the flag is OFF, returns an empty briefing and
 * emits a `briefing_disabled` trace event — pipeline behaves exactly as today.
 *
 * When ON, populates only stable, safe sections via the Turn Cache and emits
 * `briefing_started`, `briefing_built`, and `briefing_finished`. The result is
 * NOT consumed by the LLM in PR-006.
 */
export async function buildSofiaBriefing(input: BriefingBuildInput): Promise<BriefingBuildResult> {
  const { tracer, metrics = null, supabase = null } = input;
  const t0 = Date.now();

  if (!isBriefingEnabled()) {
    tracer?.emit("briefing_disabled", { reason: "feature_flag_off" });
    return { briefing: emptyBriefing(), enabled: false, duration_ms: 0 };
  }

  tracer?.emit("briefing_started", {
    shop_id: input.shopId,
    context: input.context,
  });

  const sourceBySection: Record<string, BriefingSectionSource> = {};
  const sectionsPresent: string[] = [];
  const briefing: SofiaBriefingV1 = {
    version: "v1",
    generated_at: new Date().toISOString(),
  };

  // Scope — always present.
  briefing.scope = {
    shop_id: input.shopId,
    thread_id: input.threadId,
    user_id: input.userId,
    context: input.context,
    role: input.role ?? null,
  };
  sectionsPresent.push("scope");
  sourceBySection.scope = "live";

  // Customer reference (id only — never PII).
  if (input.clientId) {
    briefing.customer = { id: input.clientId };
    sectionsPresent.push("customer");
    sourceBySection.customer = "live";
  }

  const scopeReady = Boolean(input.shopId && input.threadId);
  const canQuery = Boolean(supabase && input.shopId);

  // SHOP — name from caller. Timezone column is not in the public schema yet;
  // mark the section as `live` when the name is present, else `unavailable`.
  if (input.shopId) {
    const hasName = input.shopName != null;
    briefing.shop = {
      id: input.shopId,
      name: input.shopName ?? null,
      timezone: null,
    };
    sectionsPresent.push("shop");
    sourceBySection.shop = hasName ? "live" : "unavailable";
  } else {
    sourceBySection.shop = "unavailable";
  }

  // PROFESSIONALS — Turn Cache (stable per turn).
  if (canQuery && scopeReady && supabase) {
    const { value, source } = await safeLoad(
      async () => {
        let cacheHit = false;
        const result = await turnCacheGetOrLoad({
          scope: { shopId: input.shopId!, threadId: input.threadId! },
          resource: "professionals",
          tracer: tracer ?? null,
          metrics,
          loader: async () => {
            cacheHit = false;
            const { data } = await supabase
              .from("professionals")
              .select("id, name, specialty, active")
              .eq("shop_id", input.shopId!)
              .eq("active", true)
              .order("name");
            return (data ?? []) as BriefingProfessional[];
          },
        });
        // Heuristic: if loader did not run, it was a hit. We re-derive
        // truncation/count below.
        cacheHit = !cacheHit;
        return { rows: result, cacheHit };
      },
      { rows: [] as BriefingProfessional[], cacheHit: false },
      "cache",
    );
    const rows = Array.isArray(value.rows) ? value.rows : [];
    const total = rows.length;
    const items = rows.slice(0, MAX_PROFESSIONALS);
    briefing.professionals = {
      items,
      total,
      truncated: total > MAX_PROFESSIONALS,
    };
    sectionsPresent.push("professionals");
    sourceBySection.professionals = source;
  } else {
    sourceBySection.professionals = "unavailable";
  }

  // SERVICES — Turn Cache (stable per turn). No subKey: full list per shop.
  if (canQuery && scopeReady && supabase) {
    const { value, source } = await safeLoad(
      async () => {
        const result = await turnCacheGetOrLoad({
          scope: { shopId: input.shopId!, threadId: input.threadId! },
          resource: "services",
          subKey: "__all__",
          tracer: tracer ?? null,
          metrics,
          loader: async () => {
            const { data } = await supabase
              .from("services")
              .select("id, name, duration_minutes, price, active")
              .eq("shop_id", input.shopId!)
              .eq("active", true)
              .order("name");
            return (data ?? []) as BriefingService[];
          },
        });
        return result;
      },
      [] as BriefingService[],
      "cache",
    );
    const rows = Array.isArray(value) ? value : [];
    const total = rows.length;
    const items = rows.slice(0, MAX_SERVICES);
    briefing.services = {
      items,
      total,
      truncated: total > MAX_SERVICES,
    };
    sectionsPresent.push("services");
    sourceBySection.services = source;
  } else {
    sourceBySection.services = "unavailable";
  }

  // Permissions — coarse, context-based booleans. No DB access.
  const ctx = input.context;
  const isStaff = ctx === "reception" || ctx === "owner";
  briefing.permissions = {
    can_view_shop: Boolean(input.shopId),
    can_view_professionals: Boolean(input.shopId),
    can_view_services: Boolean(input.shopId),
    can_book_for_others: isStaff,
    can_view_financials: ctx === "owner" || ctx === "platform_admin",
    is_platform_admin: ctx === "platform_admin",
  };
  sectionsPresent.push("permissions");
  sourceBySection.permissions = "live";

  // Meta — last so estimated_token_size reflects the full payload.
  briefing.meta = {
    sections_present: sectionsPresent,
    section_count: sectionsPresent.length,
    source_by_section: sourceBySection,
    estimated_token_size: 0,
  };
  briefing.meta.estimated_token_size = estimateTokens(briefing);

  const duration_ms = Date.now() - t0;

  // Trace ONLY metadata — never the briefing content itself.
  tracer?.emit("briefing_built", {
    briefing_enabled: true,
    sections_present: sectionsPresent,
    section_count: sectionsPresent.length,
    source_by_section: sourceBySection,
    build_duration_ms: duration_ms,
    estimated_token_size: briefing.meta.estimated_token_size,
    professionals_total: briefing.professionals?.total ?? 0,
    professionals_truncated: briefing.professionals?.truncated ?? false,
    services_total: briefing.services?.total ?? 0,
    services_truncated: briefing.services?.truncated ?? false,
  });

  tracer?.emit("briefing_finished", {
    duration_ms,
    briefing_duration_ms: duration_ms,
    populated: true,
  });

  return { briefing, enabled: true, duration_ms };
}
