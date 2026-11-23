// Sofia Manager — Trend Analysis server function (PR-043).
//
// Super-admin pode consultar global ou por loja. Shop members podem
// consultar apenas a própria loja (validação por RLS + checagem dupla).
// Retorna apenas agregados; nenhuma PII.

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  buildManagerTrendAnalysis,
  type SofiaManagerTrendAnalysis,
} from "@/lib/sofia-manager-trend-analyzer.server";
import type { ManagerSnapshotRow } from "@/lib/sofia-manager-timeseries.server";

export type { SofiaManagerTrendAnalysis } from "@/lib/sofia-manager-trend-analyzer.server";

const InputSchema = z.object({
  windowDays: z.number().int().min(1).max(365).optional(),
  shopId: z.string().uuid().optional(),
});

const DEFAULT_WINDOW_DAYS = 30;
const MAX_ROWS = 2000;

export const getSofiaManagerTrendAnalysis = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => InputSchema.parse(data ?? {}))
  .handler(async ({ data, context }): Promise<SofiaManagerTrendAnalysis> => {
    const { data: isAdmin } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "super_admin",
    });

    // Non-admin callers MUST scope to their own shop. RLS also enforces
    // this server-side; we still gate to fail fast with a clear error.
    if (!isAdmin && !data.shopId) {
      throw new Error("shopId obrigatório para usuários não-admin");
    }

    const windowDays = data.windowDays ?? DEFAULT_WINDOW_DAYS;
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();

    let query = context.supabase
      .from("sofia_manager_snapshots")
      .select(
        [
          "created_at",
          "overall_score",
          "overall_status",
          "relationship_score",
          "sales_score",
          "concierge_score",
          "ai_score",
          "booking_score",
          "conversation_score",
          "cache_score",
          "alerts_count",
        ].join(","),
      )
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .limit(MAX_ROWS);

    if (data.shopId) {
      query = query.eq("shop_id", data.shopId);
    }

    const { data: rows, error } = await query;
    if (error) {
      return buildManagerTrendAnalysis({
        rows: [],
        windowDays,
        shopId: data.shopId ?? null,
      });
    }

    return buildManagerTrendAnalysis({
      rows: (rows ?? []) as unknown as ManagerSnapshotRow[],
      windowDays,
      shopId: data.shopId ?? null,
    });
  });
