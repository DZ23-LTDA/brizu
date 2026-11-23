// Sofia Manager — Operational Alerts server function (PR-044).
//
// Super-admin gated (no shopId) returns global alerts using snapshot + trend.
// Shop members/owners can scope by shopId; in that case snapshot is omitted
// (snapshot aggregator is admin-only) and alerts derive from trend analysis
// scoped to the caller's shop via RLS.
//
// Advisory only. No PII. No automation.

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/observability.server";
import {
  evaluateManagerAlerts,
  type SofiaManagerAlertsResult,
} from "@/lib/sofia-manager-alerts.server";
import { getSofiaManagerSnapshot, type SofiaManagerSnapshot } from "@/lib/sofia-manager.functions";
import {
  getSofiaManagerTrendAnalysis,
  type SofiaManagerTrendAnalysis,
} from "@/lib/sofia-manager-trend.functions";

export type {
  SofiaManagerAlert,
  SofiaManagerAlertSeverity,
  SofiaManagerAlertSourceModule,
  SofiaManagerAlertType,
  SofiaManagerAlertsResult,
  ManagerAlertsAggregate,
} from "@/lib/sofia-manager-alerts.server";

const InputSchema = z.object({
  windowDays: z.number().int().min(1).max(365).optional(),
  shopId: z.string().uuid().optional(),
});

const DEFAULT_WINDOW_DAYS = 30;

function emitAlertsTrace(
  event: "manager_alerts_evaluated" | "manager_alert_generated",
  fields: Record<string, unknown>,
) {
  if (process.env.SOFIA_TRACE_MODE !== "true") return;
  try {
    logger.info("sofia_trace", event, {
      category: "sofia_trace",
      event,
      ...fields,
    });
  } catch {
    // never break the request
  }
}

async function safe<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

export const getSofiaManagerAlerts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => InputSchema.parse(data ?? {}))
  .handler(async ({ data, context }): Promise<SofiaManagerAlertsResult> => {
    const { data: isAdmin } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "super_admin",
    });

    if (!isAdmin && !data.shopId) {
      throw new Error("shopId obrigatório para usuários não-admin");
    }

    const windowDays = data.windowDays ?? DEFAULT_WINDOW_DAYS;

    // Snapshot aggregator is admin-only; skip for scoped shop callers.
    const snapshotPromise: Promise<SofiaManagerSnapshot | null> = isAdmin
      ? safe<SofiaManagerSnapshot>(getSofiaManagerSnapshot())
      : Promise.resolve(null);

    const trendPromise = safe<SofiaManagerTrendAnalysis>(
      getSofiaManagerTrendAnalysis({
        data: { windowDays, shopId: data.shopId },
      }),
    );

    const [snapshot, trend] = await Promise.all([snapshotPromise, trendPromise]);

    const result = evaluateManagerAlerts({
      snapshot,
      trend,
      shopId: data.shopId ?? null,
    });

    emitAlertsTrace("manager_alerts_evaluated", {
      shop_id: result.shop_id,
      total: result.aggregate.total,
      critical: result.aggregate.by_severity.critical,
      warning: result.aggregate.by_severity.warning,
      info: result.aggregate.by_severity.info,
      window_days: windowDays,
    });

    for (const a of result.alerts) {
      emitAlertsTrace("manager_alert_generated", {
        shop_id: result.shop_id,
        severity: a.severity,
        type: a.type,
        module: a.source_module,
        score: a.score,
      });
    }

    return result;
  });
