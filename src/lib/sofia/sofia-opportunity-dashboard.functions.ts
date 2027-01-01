// Sofia Sales Engine — Opportunity Dashboard aggregates (PR-025)
//
// Read-only server function returning aggregated opportunity metrics from
// `public.sofia_opportunities`. Super_admin gated.
//
// Safety: never returns PII or individual conversations — only aggregates.

import { createServerFn } from "@tanstack/react-start";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { OpportunityType } from "@/lib/sofia/sofia-opportunity-engine.server";
import { isSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { lerTudoPorId } from "@/lib/comum/leitura-paginada";

type OpportunityBandKey = "ignore" | "low" | "medium" | "high" | "very_high";
type OpportunityStatusKey = "detected" | "ignored" | "converted" | "expired";

type SofiaSalesHintsAggregate = {
  /** Whether persisted hint aggregates are available. PR-027: true when the table has rows. */
  persisted: boolean;
  hints_enabled: boolean;
  generated: number;
  applied: number;
  skipped: number;
  applied_rate: number;
  should_offer_now_rate: number;
  conversion_rate: number;
  opportunities_converted: number;
  opportunities_expired: number;
  by_type: Array<{ type: string; generated: number; applied: number; converted: number }>;
  by_moment: Array<{ moment: string; count: number }>;
  top_types: Array<{ type: string; count: number }>;
};

export type SofiaOpportunityDashboard = {
  has_data: boolean;
  total_opportunities: number;
  by_type: Record<OpportunityType, number>;
  by_band: Record<OpportunityBandKey, number>;
  by_status: Record<OpportunityStatusKey, number>;
  avg_score: number;
  daily_counts: Array<{ day: string; count: number }>;
  persistence_enabled: boolean;
  sales_hints: SofiaSalesHintsAggregate;
};

const EMPTY_BY_TYPE: Record<OpportunityType, number> = {
  beard_combo: 0,
  premium_upgrade: 0,
  haircut_frequency: 0,
  loyalty_invitation: 0,
  membership_candidate: 0,
  product_offer: 0,
  inactive_return: 0,
  vip_upgrade: 0,
  birthday: 0,
  unknown: 0,
};

const EMPTY_BY_BAND: Record<OpportunityBandKey, number> = {
  ignore: 0,
  low: 0,
  medium: 0,
  high: 0,
  very_high: 0,
};

const EMPTY_BY_STATUS: Record<OpportunityStatusKey, number> = {
  detected: 0,
  ignored: 0,
  converted: 0,
  expired: 0,
};

export const getSofiaOpportunityDashboard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<SofiaOpportunityDashboard> => {
    const isAdmin = await isSuperAdmin(context);
    if (!isAdmin) throw new Error("Forbidden");

    const persistenceEnabled = lerAmbiente("SOFIA_OPPORTUNITY_ENGINE_ENABLED") === "true";
    const hintsEnabled = lerAmbiente("SOFIA_SALES_HINTS_ENABLED") === "true";

    const emptySalesHints: SofiaSalesHintsAggregate = {
      persisted: false,
      hints_enabled: hintsEnabled,
      generated: 0,
      applied: 0,
      skipped: 0,
      applied_rate: 0,
      should_offer_now_rate: 0,
      conversion_rate: 0,
      opportunities_converted: 0,
      opportunities_expired: 0,
      by_type: [],
      by_moment: [],
      top_types: [],
    };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const { data, error } = await lerTudoPorId(() =>
      supabaseAdmin
        .from("sofia_opportunities")
        .select("id, opportunity_type, band, status, score, created_at")
        .gte("created_at", since),
    );

    if (error || !data) {
      return {
        has_data: false,
        total_opportunities: 0,
        by_type: { ...EMPTY_BY_TYPE },
        by_band: { ...EMPTY_BY_BAND },
        by_status: { ...EMPTY_BY_STATUS },
        avg_score: 0,
        daily_counts: [],
        persistence_enabled: persistenceEnabled,
        sales_hints: emptySalesHints,
      };
    }

    const by_type = { ...EMPTY_BY_TYPE };
    const by_band = { ...EMPTY_BY_BAND };
    const by_status = { ...EMPTY_BY_STATUS };
    const daily = new Map<string, number>();
    let scoreSum = 0;
    let scoreCount = 0;

    for (const row of data as Array<{
      opportunity_type: string;
      band: string;
      status: string;
      score: number | null;
      created_at: string;
    }>) {
      if (row.opportunity_type in by_type) {
        by_type[row.opportunity_type as OpportunityType] += 1;
      }
      if (row.band in by_band) {
        by_band[row.band as OpportunityBandKey] += 1;
      }
      if (row.status in by_status) {
        by_status[row.status as OpportunityStatusKey] += 1;
      }
      if (typeof row.score === "number" && Number.isFinite(row.score)) {
        scoreSum += row.score;
        scoreCount += 1;
      }
      const day = (row.created_at ?? "").slice(0, 10);
      if (day) daily.set(day, (daily.get(day) ?? 0) + 1);
    }

    const daily_counts = Array.from(daily.entries())
      .map(([day, count]) => ({ day, count }))
      .sort((a, b) => (a.day < b.day ? -1 : 1));

    // PR-027: real persisted aggregates from sales_hint_events.
    let salesHints: SofiaSalesHintsAggregate = { ...emptySalesHints };
    try {
      const { data: hintRows } = await lerTudoPorId(() =>
        supabaseAdmin
          .from("sales_hint_events")
          .select("id, event_name, opportunity_type, suggested_moment, should_offer_now, applied")
          .gte("created_at", since),
      );

      if (hintRows && hintRows.length > 0) {
        const rows = hintRows as Array<{
          event_name: string;
          opportunity_type: string;
          suggested_moment: string;
          should_offer_now: boolean;
          applied: boolean;
        }>;
        let generated = 0;
        let applied = 0;
        let skipped = 0;
        let offerNow = 0;
        const typeAgg = new Map<string, { generated: number; applied: number }>();
        const momentAgg = new Map<string, number>();
        for (const r of rows) {
          if (r.event_name === "sales_hint_generated") generated += 1;
          else if (r.event_name === "sales_hint_applied") applied += 1;
          else if (r.event_name === "sales_hint_skipped") skipped += 1;
          if (r.should_offer_now) offerNow += 1;
          const t = typeAgg.get(r.opportunity_type) ?? { generated: 0, applied: 0 };
          if (r.event_name === "sales_hint_generated") t.generated += 1;
          if (r.event_name === "sales_hint_applied") t.applied += 1;
          typeAgg.set(r.opportunity_type, t);
          momentAgg.set(r.suggested_moment, (momentAgg.get(r.suggested_moment) ?? 0) + 1);
        }
        const converted = by_status.converted;
        const expired = by_status.expired;
        salesHints = {
          persisted: true,
          hints_enabled: hintsEnabled,
          generated,
          applied,
          skipped,
          applied_rate: generated > 0 ? Math.round((applied / generated) * 100) / 100 : 0,
          should_offer_now_rate:
            rows.length > 0 ? Math.round((offerNow / rows.length) * 100) / 100 : 0,
          conversion_rate: applied > 0 ? Math.round((converted / applied) * 100) / 100 : 0,
          opportunities_converted: converted,
          opportunities_expired: expired,
          by_type: Array.from(typeAgg.entries())
            .map(([type, v]) => ({
              type,
              generated: v.generated,
              applied: v.applied,
              converted: 0,
            }))
            .sort((a, b) => b.generated - a.generated)
            .slice(0, 10),
          by_moment: Array.from(momentAgg.entries())
            .map(([moment, count]) => ({ moment, count }))
            .sort((a, b) => b.count - a.count),
          top_types: Array.from(typeAgg.entries())
            .map(([type, v]) => ({ type, count: v.generated }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 5),
        };
      } else {
        // Fallback: derive eligible types from opportunity bands (PR-026 proxy).
        const eligibleTypes = new Map<string, number>();
        for (const row of data as Array<{ opportunity_type: string; band: string }>) {
          if (row.band === "high" || row.band === "very_high") {
            eligibleTypes.set(
              row.opportunity_type,
              (eligibleTypes.get(row.opportunity_type) ?? 0) + 1,
            );
          }
        }
        salesHints = {
          ...emptySalesHints,
          top_types: Array.from(eligibleTypes.entries())
            .map(([type, count]) => ({ type, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 5),
        };
      }
    } catch {
      // keep emptySalesHints fallback
    }

    return {
      has_data: data.length > 0,
      total_opportunities: data.length,
      by_type,
      by_band,
      by_status,
      avg_score: scoreCount > 0 ? Math.round((scoreSum / scoreCount) * 10) / 10 : 0,
      daily_counts,
      persistence_enabled: persistenceEnabled,
      sales_hints: salesHints,
    };
  });
