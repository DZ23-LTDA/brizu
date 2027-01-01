// Sofia Sales Engine — Dashboard aggregates (PR-022)
//
// Read-only server function returning ONLY aggregated counts/averages from
// `public.sofia_customer_profiles`. Never returns individual rows or PII.
// Restricted to super_admin to mirror the Sofia quality dashboard.

import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { lerTudoPorId } from "@/lib/comum/leitura-paginada";

export type SofiaSalesDashboard = {
  has_data: boolean;
  total_profiles: number;
  customer_types: Record<string, number>;
  sales_profiles: Record<string, number>;
  recommendation_profiles: Record<string, number>;
  ltv_bands: Record<string, number>;
  vip_candidates: number;
  vip: number;
  loyalty_members: number;
  avg_confidence: number;
  // PR-023 sync metrics
  last_sync_at: string | null;
  last_created_at: string | null;
  avg_profile_age_days: number | null;
};

type Row = {
  customer_type: string | null;
  sales_profile: string | null;
  recommendation_profile: string | null;
  estimated_ltv_band: string | null;
  vip_candidate: boolean | null;
  vip: boolean | null;
  loyalty_member: boolean | null;
  confidence: number | null;
  updated_at: string | null;
  created_at: string | null;
};

function bump(map: Record<string, number>, key: string | null | undefined) {
  const k = key ?? "unknown";
  map[k] = (map[k] ?? 0) + 1;
}

export const getSofiaSalesDashboard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<SofiaSalesDashboard> => {
    const isAdmin = await isSuperAdmin(context);
    if (!isAdmin) throw new Error("Forbidden");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await lerTudoPorId<Row>(() =>
      supabaseAdmin
        .from("sofia_customer_profiles")
        .select(
          "id, customer_type, sales_profile, recommendation_profile, estimated_ltv_band, vip_candidate, vip, loyalty_member, confidence, updated_at, created_at",
        ),
    );

    const empty: SofiaSalesDashboard = {
      has_data: false,
      total_profiles: 0,
      customer_types: {},
      sales_profiles: {},
      recommendation_profiles: {},
      ltv_bands: {},
      vip_candidates: 0,
      vip: 0,
      loyalty_members: 0,
      avg_confidence: 0,
      last_sync_at: null,
      last_created_at: null,
      avg_profile_age_days: null,
    };
    if (error || !data || data.length === 0) return empty;

    const rows = data;
    const out: SofiaSalesDashboard = { ...empty, total_profiles: rows.length, has_data: true };
    let confSum = 0;
    let confCount = 0;
    let lastSync = 0;
    let lastCreated = 0;
    let ageSumDays = 0;
    let ageCount = 0;
    const nowMs = Date.now();
    for (const r of rows) {
      bump(out.customer_types, r.customer_type);
      bump(out.sales_profiles, r.sales_profile);
      bump(out.recommendation_profiles, r.recommendation_profile);
      bump(out.ltv_bands, r.estimated_ltv_band);
      if (r.vip_candidate) out.vip_candidates++;
      if (r.vip) out.vip++;
      if (r.loyalty_member) out.loyalty_members++;
      if (typeof r.confidence === "number" && Number.isFinite(r.confidence)) {
        confSum += r.confidence;
        confCount++;
      }
      const u = r.updated_at ? Date.parse(r.updated_at) : NaN;
      if (Number.isFinite(u)) {
        if (u > lastSync) lastSync = u;
        ageSumDays += (nowMs - u) / 86_400_000;
        ageCount++;
      }
      const c = r.created_at ? Date.parse(r.created_at) : NaN;
      if (Number.isFinite(c) && c > lastCreated) lastCreated = c;
    }
    out.avg_confidence = confCount > 0 ? Number((confSum / confCount).toFixed(2)) : 0;
    out.last_sync_at = lastSync > 0 ? new Date(lastSync).toISOString() : null;
    out.last_created_at = lastCreated > 0 ? new Date(lastCreated).toISOString() : null;
    out.avg_profile_age_days = ageCount > 0 ? Number((ageSumDays / ageCount).toFixed(1)) : null;
    return out;
  });
