// Sofia Manager — Timeline server function (PR-042).
//
// Super-admin gated. Reads aggregated manager snapshots from
// `public.sofia_manager_snapshots` and returns a PII-free timeseries.

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  buildManagerTimeseries,
  type ManagerSnapshotRow,
  type ManagerTimeseries,
} from "@/lib/sofia-manager-timeseries.server";

export type { ManagerTimeseries } from "@/lib/sofia-manager-timeseries.server";

const InputSchema = z.object({
  windowDays: z.number().int().min(1).max(365).optional(),
  shopId: z.string().uuid().optional(),
});

const DEFAULT_WINDOW_DAYS = 30;
const MAX_ROWS = 2000;

export const getSofiaManagerTimeline = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => InputSchema.parse(data ?? {}))
  .handler(async ({ data, context }): Promise<ManagerTimeseries> => {
    const { data: isAdmin } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "super_admin",
    });
    if (!isAdmin) throw new Error("Forbidden");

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
      return buildManagerTimeseries([]);
    }
    return buildManagerTimeseries((rows ?? []) as unknown as ManagerSnapshotRow[]);
  });
