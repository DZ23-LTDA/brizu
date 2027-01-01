// Sofia Sales Engine — Customer Profile Pipeline Integration (PR-023)
//
// Best-effort background integration that runs AFTER context resolution and
// the briefing/state engine. Builds the PR-021 customer profile and persists
// it via PR-022 helpers — gated by SOFIA_CUSTOMER_PROFILE_PERSISTENCE_ENABLED.
//
// SAFETY CONTRACT:
//  - Never throws, never blocks the response.
//  - Never alters Sofia decisions, prompts, tools, or rules.
//  - Never persists PII (phone, name, email, message, prompt, token, secret).
//  - At most ONE persistence per turn (caller controls invocation).

import { lerFusoDaLoja } from "@/lib/loja/fuso-da-loja.server";
import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import {
  buildSofiaCustomerProfile,
  type CustomerHistoryPoint,
} from "@/lib/sofia/sofia-customer-profile.server";
import { persistSofiaCustomerProfile } from "@/lib/sofia/sofia-customer-profile-persistence.server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: string | null | undefined): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

export function isCustomerProfilePersistenceEnabled(): boolean {
  return lerAmbiente("SOFIA_CUSTOMER_PROFILE_PERSISTENCE_ENABLED") === "true";
}

interface RunCustomerProfilePipelineInput {
  shopId: string | null;
  customerId: string | null;
  tracer: SofiaTracer;
  source?: string;
}

/**
 * Fire-and-forget orchestrator. Awaiting the returned promise is OPTIONAL —
 * the function itself never rejects.
 */
export async function runCustomerProfilePersistence(
  input: RunCustomerProfilePipelineInput,
): Promise<{ ran: boolean; reason?: string }> {
  const tracer = input.tracer;
  const source = input.source ?? "sofia_pipeline";

  if (!isCustomerProfilePersistenceEnabled()) {
    return { ran: false, reason: "flag_off" };
  }
  if (!isUuid(input.shopId) || !isUuid(input.customerId)) {
    return { ran: false, reason: "invalid_scope" };
  }

  const shopId = input.shopId;
  const customerId = input.customerId;
  const t0 = Date.now();

  tracer.emit("customer_profile_persistence_started", {
    shop_id: shopId,
    source,
  });

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Lightweight history — last 30 completed appointments for this client.
    const { data: apptRows } = await supabaseAdmin
      .from("appointments")
      .select("starts_at, professional_id, service_id, status, price")
      .eq("shop_id", shopId)
      .eq("client_id", customerId)
      .order("starts_at", { ascending: false })
      .limit(30);

    const serviceIds = Array.from(
      new Set((apptRows ?? []).map((r) => r.service_id).filter((s): s is string => !!s)),
    );
    const serviceNames = new Map<string, string>();
    if (serviceIds.length > 0) {
      const { data: svc } = await supabaseAdmin
        .from("services")
        .select("id, name")
        .in("id", serviceIds);
      for (const s of svc ?? []) {
        if (s.id && s.name) serviceNames.set(s.id, s.name);
      }
    }

    const history: CustomerHistoryPoint[] = (apptRows ?? []).map((r) => ({
      starts_at: r.starts_at ?? null,
      professional_id: r.professional_id ?? null,
      service_id: r.service_id ?? null,
      service_name: r.service_id ? (serviceNames.get(r.service_id) ?? null) : null,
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

    tracer.emit("customer_profile_built", {
      shop_id: shopId,
      customer_type: profile.customer_type,
      sales_profile: profile.sales_profile,
      recommendation_profile: profile.recommendation_profile,
      ltv_band: profile.estimated_ltv_band,
      confidence: profile.confidence,
      history_size: history.length,
    });

    const result = await persistSofiaCustomerProfile({
      shopId,
      customerId,
      profile,
      tracer,
      source,
    });

    const dt = Date.now() - t0;
    if (result.persisted) {
      tracer.emit("customer_profile_persistence_finished", {
        shop_id: shopId,
        source,
        success: true,
        duration_ms: dt,
        // Upsert: we can't distinguish insert vs update server-side without RETURNING.
        updated: null,
        inserted: null,
      });
      return { ran: true };
    }

    tracer.emit("customer_profile_persistence_failed", {
      shop_id: shopId,
      source,
      success: false,
      duration_ms: dt,
      reason: result.reason ?? "unknown",
    });
    return { ran: false, reason: result.reason ?? "persist_failed" };
  } catch (err) {
    tracer.emit("customer_profile_persistence_failed", {
      shop_id: shopId,
      source,
      success: false,
      duration_ms: Date.now() - t0,
      reason: err instanceof Error ? err.name : "exception",
    });
    return { ran: false, reason: "exception" };
  }
}
