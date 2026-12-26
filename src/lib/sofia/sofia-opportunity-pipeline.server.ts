// Sofia Sales Engine — Opportunity Pipeline Integration (PR-025)
//
// Best-effort background integration. Builds a lightweight customer profile,
// runs the PR-024 opportunity detector and persists results via PR-025
// helpers — gated by SOFIA_OPPORTUNITY_ENGINE_ENABLED.
//
// SAFETY CONTRACT:
//  - Never throws, never blocks the Sofia response.
//  - Never alters Sofia decisions, prompts, tools, or rules.
//  - Never persists PII (phone, name, email, message, prompt, token, secret).

import { lerFusoDaLoja } from "@/lib/loja/fuso-da-loja.server";
import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import {
  buildSofiaCustomerProfile,
  type CustomerHistoryPoint,
} from "@/lib/sofia/sofia-customer-profile.server";
import {
  detectSofiaOpportunities,
  type OpportunityDetectionContext,
  type SofiaOpportunity,
} from "@/lib/sofia/sofia-opportunity-engine.server";
import {
  isOpportunityEngineEnabled,
  persistSofiaOpportunities,
} from "@/lib/sofia/sofia-opportunity-persistence.server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: string | null | undefined): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

interface RunOpportunityPipelineInput {
  shopId: string | null;
  customerId: string | null;
  threadId?: string | null;
  tracer: SofiaTracer;
  context?: OpportunityDetectionContext;
  source?: string;
}

interface RunOpportunityPipelineResult {
  ran: boolean;
  reason?: string;
  count?: number;
  /** Detected opportunities (best-effort; empty when pipeline didn't run). */
  opportunities?: SofiaOpportunity[];
}

export async function runOpportunityPipeline(
  input: RunOpportunityPipelineInput,
): Promise<RunOpportunityPipelineResult> {
  const tracer = input.tracer;
  const source = input.source ?? "sofia_chat";

  if (!isOpportunityEngineEnabled()) return { ran: false, reason: "flag_off" };
  if (!isUuid(input.shopId) || !isUuid(input.customerId)) {
    return { ran: false, reason: "invalid_scope" };
  }

  const shopId = input.shopId;
  const customerId = input.customerId;

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: apptRows } = await supabaseAdmin
      .from("appointments")
      .select("starts_at, professional_id, service_id, status, price")
      .eq("shop_id", shopId)
      .eq("client_id", customerId)
      .order("starts_at", { ascending: false })
      .limit(30);

    const history: CustomerHistoryPoint[] = (apptRows ?? []).map((r) => ({
      starts_at: r.starts_at ?? null,
      professional_id: r.professional_id ?? null,
      service_id: r.service_id ?? null,
      service_name: null,
      price: typeof r.price === "number" ? r.price : null,
      status: r.status ?? null,
    }));

    const { data: loyaltyRow } = await supabaseAdmin
      .from("loyalty_accounts")
      .select("points")
      .eq("shop_id", shopId)
      .eq("client_id", customerId)
      .maybeSingle();

    const profile = buildSofiaCustomerProfile({
      fuso: await lerFusoDaLoja(supabaseAdmin, shopId),
      history,
      loyalty: loyaltyRow
        ? {
            active:
              typeof (loyaltyRow as { points?: number }).points === "number" &&
              ((loyaltyRow as { points?: number }).points ?? 0) > 0,
            points:
              typeof (loyaltyRow as { points?: number }).points === "number"
                ? ((loyaltyRow as { points?: number }).points ?? null)
                : null,
          }
        : null,
      totalCompleted: history.filter((h) => (h.status ?? "completed") === "completed").length,
      scope: { shop_id: shopId },
    });

    const { opportunities } = detectSofiaOpportunities({
      profile,
      context: { ...(input.context ?? {}), shop_id: shopId, thread_id: input.threadId ?? null },
      tracer,
      limit: 5,
    });

    if (!opportunities.length) return { ran: true, count: 0, opportunities: [] };

    const result = await persistSofiaOpportunities({
      shopId,
      customerId,
      threadId: input.threadId ?? null,
      opportunities,
      tracer,
      source,
    });

    return {
      ran: result.persisted,
      count: result.count,
      reason: result.reason,
      opportunities,
    };
  } catch (err) {
    return { ran: false, reason: err instanceof Error ? err.name : "exception" };
  }
}
