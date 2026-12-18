// Sofia Concierge — Status server function (PR-020).
//
// Exposes health + readiness + alerts for the platform dashboard. Super-admin
// only. Returns aggregated metadata; no PII, no raw events.

import { createServerFn } from "@tanstack/react-start";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { logger } from "@/lib/infra/observability.server";
import {
  evaluateSofiaConciergeHealth,
  type SofiaConciergeHealth,
} from "@/lib/sofia/sofia-concierge-health.server";
import {
  evaluateSofiaConciergeReadiness,
  type SofiaConciergeReadiness,
} from "@/lib/sofia/sofia-concierge-readiness.server";

const CONCIERGE_VERSION = "2.0.0-pr020";

export type SofiaConciergeStatus = {
  version: string;
  health: SofiaConciergeHealth;
  readiness: SofiaConciergeReadiness;
};

function emitTrace(
  event: "concierge_health_evaluated" | "concierge_readiness_checked",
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
    // best-effort
  }
}

export const getSofiaConciergeStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<SofiaConciergeStatus> => {
    await assertSuperAdmin(context);

    // Probe persistence/dashboard via a 1-row select.
    let persistence_ok = true;
    let dashboard_ok = true;
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { error } = await supabaseAdmin
        .from("sofia_quality_events")
        .select("id", { count: "exact", head: true })
        .limit(1);
      if (error) {
        persistence_ok = false;
        dashboard_ok = false;
      }
    } catch {
      persistence_ok = false;
      dashboard_ok = false;
    }

    const health = evaluateSofiaConciergeHealth();
    const readiness = evaluateSofiaConciergeReadiness({
      persistence_ok,
      dashboard_ok,
    });

    emitTrace("concierge_health_evaluated", {
      status: health.status,
      score: health.score,
      alerts_count: health.alerts.length,
      modules_enabled: health.modules.filter((m) => m.enabled).length,
    });
    emitTrace("concierge_readiness_checked", {
      ready: readiness.ready,
      items_count: readiness.items.length,
      pass: readiness.items.filter((i) => i.status === "pass").length,
      warn: readiness.items.filter((i) => i.status === "warn").length,
      fail: readiness.items.filter((i) => i.status === "fail").length,
    });

    return { version: CONCIERGE_VERSION, health, readiness };
  });
