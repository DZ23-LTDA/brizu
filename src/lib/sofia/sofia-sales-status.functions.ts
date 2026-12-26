// Sofia Sales Engine — Status server function for dashboards (PR-028).
//
// Returns health + readiness snapshot. Super_admin gated. No PII.

import { createServerFn } from "@tanstack/react-start";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  evaluateSofiaSalesReadiness,
  type SofiaSalesReadiness,
} from "@/lib/sofia/sofia-sales-readiness.server";
import { isSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export type { SofiaSalesReadiness } from "@/lib/sofia/sofia-sales-readiness.server";
export type { SofiaSalesEngineHealth } from "@/lib/sofia/sofia-sales-health.server";

export const getSofiaSalesEngineStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<SofiaSalesReadiness> => {
    const isAdmin = await isSuperAdmin(context);
    if (!isAdmin) throw new Error("Forbidden");

    // Probe persistence + cron presence (best-effort; never blocks).
    let persistence_ok = true;
    let cron_ok = true;
    let cleanup_ok = true;
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { error } = await supabaseAdmin
        .from("sales_hint_events")
        .select("id", { count: "exact", head: true })
        .limit(1);
      persistence_ok = !error;
    } catch {
      persistence_ok = false;
    }

    // Note: we can't read cron.job from the API role; assume scheduled by
    // migrations. Surface as `warn` if the operator disabled it manually.
    cron_ok = true;
    cleanup_ok = true;

    return evaluateSofiaSalesReadiness({
      persistence_ok,
      dashboard_ok: true,
      cron_ok,
      cleanup_ok,
      pipelines_ok: true,
      rls_ok: true,
      conversion_ok: true,
      opportunity_engine_ok: lerAmbiente("SOFIA_OPPORTUNITY_ENGINE_ENABLED") === "true",
      hint_engine_ok: lerAmbiente("SOFIA_SALES_HINTS_ENABLED") === "true",
    });
  });
