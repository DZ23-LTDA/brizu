// Sofia Manager — Timeline server function (PR-042).
//
// Super-admin gated. Reads aggregated manager snapshots from
// `public.sofia_manager_snapshots` and returns a PII-free timeseries.

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  buildManagerTimeseries,
  type ManagerTimeseries,
} from "@/lib/sofia/sofia-manager-timeseries.server";
import { lerSnapshotsDoGerente } from "@/lib/sofia/sofia-manager-snapshots.server";
import { isSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export type { ManagerTimeseries } from "@/lib/sofia/sofia-manager-timeseries.server";

const InputSchema = z.object({
  windowDays: z.number().int().min(1).max(365).optional(),
  shopId: z.string().uuid().optional(),
});

const DEFAULT_WINDOW_DAYS = 30;

export const getSofiaManagerTimeline = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => InputSchema.parse(data ?? {}))
  .handler(async ({ data, context }): Promise<ManagerTimeseries> => {
    const isAdmin = await isSuperAdmin(context);
    if (!isAdmin) throw new Error("Forbidden");

    const windowDays = data.windowDays ?? DEFAULT_WINDOW_DAYS;
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();

    return buildManagerTimeseries(
      await lerSnapshotsDoGerente(context.supabase, since, data.shopId),
    );
  });
