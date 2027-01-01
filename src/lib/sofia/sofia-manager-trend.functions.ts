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
} from "@/lib/sofia/sofia-manager-trend-analyzer.server";
import { lerSnapshotsDoGerente } from "@/lib/sofia/sofia-manager-snapshots.server";
import { isSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export type { SofiaManagerTrendAnalysis } from "@/lib/sofia/sofia-manager-trend-analyzer.server";

const InputSchema = z.object({
  windowDays: z.number().int().min(1).max(365).optional(),
  shopId: z.string().uuid().optional(),
});

const DEFAULT_WINDOW_DAYS = 30;

export const getSofiaManagerTrendAnalysis = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => InputSchema.parse(data ?? {}))
  .handler(async ({ data, context }): Promise<SofiaManagerTrendAnalysis> => {
    const isAdmin = await isSuperAdmin(context);

    // Non-admin callers MUST scope to their own shop. RLS also enforces
    // this server-side; we still gate to fail fast with a clear error.
    if (!isAdmin && !data.shopId) {
      throw new Error("shopId obrigatório para usuários não-admin");
    }

    const windowDays = data.windowDays ?? DEFAULT_WINDOW_DAYS;
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();

    const rows = await lerSnapshotsDoGerente(context.supabase, since, data.shopId);
    return buildManagerTrendAnalysis({ rows, windowDays, shopId: data.shopId ?? null });
  });
