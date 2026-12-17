// Sofia Manager — Shop Health Index server function (PR-045).
//
// Super-admin (global) or shop-scoped (owner/staff via RLS) executive index.
// Returns only aggregates / enums — no PII.

import { createServerFn } from "@tanstack/react-start";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/observability.server";
import {
  computeShopHealthIndex,
  generateExecutiveInsights,
  type ExecutiveInsights,
  type SofiaShopHealthIndex,
} from "@/lib/sofia/sofia-shop-health.server";
import {
  getSofiaManagerSnapshot,
  type SofiaManagerSnapshot,
} from "@/lib/sofia/sofia-manager.functions";
import {
  getSofiaManagerTrendAnalysis,
  type SofiaManagerTrendAnalysis,
} from "@/lib/sofia/sofia-manager-trend.functions";
import {
  getSofiaManagerAlerts,
  type SofiaManagerAlertsResult,
} from "@/lib/sofia/sofia-manager-alerts.functions";
import { isSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export type {
  SofiaShopHealthIndex,
  ShopHealthBand,
  ExecutiveInsights,
  ExecutiveInsight,
  ExecutiveInsightKind,
} from "@/lib/sofia/sofia-shop-health.server";

export interface SofiaShopHealthResult {
  shop_id: string | null;
  window_days: number;
  index: SofiaShopHealthIndex;
  insights: ExecutiveInsights;
}

const InputSchema = z.object({
  windowDays: z.number().int().min(1).max(365).optional(),
  shopId: z.string().uuid().optional(),
});

const DEFAULT_WINDOW_DAYS = 30;

function emitTrace(
  event: "shop_health_index_generated" | "executive_insights_generated",
  fields: Record<string, unknown>,
) {
  if (lerAmbiente("SOFIA_TRACE_MODE") !== "true") return;
  try {
    logger.info("sofia_trace", event, { category: "sofia_trace", event, ...fields });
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

export const getSofiaShopHealthIndex = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => InputSchema.parse(data ?? {}))
  .handler(async ({ data, context }): Promise<SofiaShopHealthResult> => {
    const isAdmin = await isSuperAdmin(context);

    if (!isAdmin && !data.shopId) {
      throw new Error("shopId obrigatório para usuários não-admin");
    }

    const windowDays = data.windowDays ?? DEFAULT_WINDOW_DAYS;
    const shopId = data.shopId ?? null;

    // Snapshot é admin-only; mantemos null para callers scoped por loja.
    const snapshotPromise: Promise<SofiaManagerSnapshot | null> = isAdmin
      ? safe<SofiaManagerSnapshot>(getSofiaManagerSnapshot())
      : Promise.resolve(null);

    const trendPromise = safe<SofiaManagerTrendAnalysis>(
      getSofiaManagerTrendAnalysis({ data: { windowDays, shopId: shopId ?? undefined } }),
    );
    const alertsPromise = safe<SofiaManagerAlertsResult>(
      getSofiaManagerAlerts({ data: { windowDays, shopId: shopId ?? undefined } }),
    );

    const [snapshot, trend, alerts] = await Promise.all([
      snapshotPromise,
      trendPromise,
      alertsPromise,
    ]);

    const index = computeShopHealthIndex({ snapshot, trend, alerts });
    const insights = generateExecutiveInsights({ snapshot, trend, alerts }, index);

    emitTrace("shop_health_index_generated", {
      shop_id: shopId,
      overall_index: index.overall_index,
      band: index.overall_band,
      window_days: windowDays,
    });
    emitTrace("executive_insights_generated", {
      shop_id: shopId,
      overall_index: index.overall_index,
      band: index.overall_band,
      strengths_count: insights.strengths.length,
      risks_count: insights.risks.length,
    });

    return { shop_id: shopId, window_days: windowDays, index, insights };
  });
