// Sofia Manager Core — Snapshot server function (PR-041).
//
// Super-admin gated. Aggregates already-existing Sofia dashboards/health
// signals into a single SofiaManagerSnapshot. No new business rules. No PII.

import { createServerFn } from "@tanstack/react-start";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/observability.server";
import {
  buildSofiaManagerSnapshot,
  SOFIA_MANAGER_VERSION,
  type SofiaManagerSnapshot,
} from "@/lib/sofia/sofia-manager-core.server";

import {
  getSofiaQualityDashboard,
  type SofiaQualityDashboard,
} from "@/lib/sofia/sofia-quality-dashboard.functions";
import {
  getSofiaConciergeStatus,
  type SofiaConciergeStatus,
} from "@/lib/sofia/sofia-concierge-status.functions";
import {
  getSofiaSalesDashboard,
  type SofiaSalesDashboard,
} from "@/lib/sofia/sofia-sales-dashboard.functions";
import {
  getSofiaOpportunityDashboard,
  type SofiaOpportunityDashboard,
} from "@/lib/sofia/sofia-opportunity-dashboard.functions";
import {
  getSofiaRelationshipDashboard,
  type SofiaRelationshipDashboard,
} from "@/lib/sofia/sofia-relationship-dashboard.functions";
import {
  getSofiaSalesEngineStatus,
  type SofiaSalesReadiness,
} from "@/lib/sofia/sofia-sales-status.functions";
import { isSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export type { SofiaManagerSnapshot } from "@/lib/sofia/sofia-manager-core.server";
export { SOFIA_MANAGER_VERSION } from "@/lib/sofia/sofia-manager-core.server";

function emitManagerTrace(
  event: "manager_snapshot_generated" | "manager_health_evaluated",
  fields: Record<string, unknown>,
) {
  if (lerAmbiente("SOFIA_TRACE_MODE") !== "true") return;
  try {
    logger.info("sofia_trace", event, {
      category: "sofia_trace",
      event,
      ...fields,
    });
  } catch {
    // best-effort, never break the request
  }
}

async function safe<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

export const getSofiaManagerSnapshot = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<SofiaManagerSnapshot> => {
    const isAdmin = await isSuperAdmin(context);
    if (!isAdmin) throw new Error("Forbidden");

    const [concierge, quality, sales, opportunities, relationship, salesEngine] = await Promise.all(
      [
        safe<SofiaConciergeStatus>(getSofiaConciergeStatus()),
        safe<SofiaQualityDashboard>(getSofiaQualityDashboard({ data: { windowDays: 14 } })),
        safe<SofiaSalesDashboard>(getSofiaSalesDashboard()),
        safe<SofiaOpportunityDashboard>(getSofiaOpportunityDashboard()),
        safe<SofiaRelationshipDashboard>(getSofiaRelationshipDashboard()),
        safe<SofiaSalesReadiness>(getSofiaSalesEngineStatus()),
      ],
    );

    const snapshot = buildSofiaManagerSnapshot({
      concierge,
      quality,
      sales,
      opportunities,
      relationship,
      salesEngine,
    });

    emitManagerTrace("manager_health_evaluated", {
      score: snapshot.overall_score,
      status: snapshot.overall_status,
      manager_version: SOFIA_MANAGER_VERSION,
      modules: {
        relationship: snapshot.relationship_health.status,
        sales: snapshot.sales_health.status,
        concierge: snapshot.concierge_health.status,
        ai: snapshot.ai_health.status,
        booking: snapshot.booking_health.status,
        conversation: snapshot.conversation_health.status,
        cache: snapshot.cache_health.status,
      },
    });
    emitManagerTrace("manager_snapshot_generated", {
      score: snapshot.overall_score,
      status: snapshot.overall_status,
      alerts_count: snapshot.alerts_count,
      pending_reviews: snapshot.pending_reviews,
      recommendations_pending: snapshot.recommendations_pending,
      generated_at: snapshot.generated_at,
    });

    return snapshot;
  });
