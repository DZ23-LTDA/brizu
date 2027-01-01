// Sofia Concierge — Quality Dashboard aggregator (PR-018 + PR-019).
//
// Server function that returns ONLY aggregated metrics from
// `public.sofia_quality_events` to power `/platform/sofia-qualidade`.
// Restricted to super_admin callers. Never returns raw rows or PII.

import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { lerTudoPorId } from "@/lib/comum/leitura-paginada";
import { logger } from "@/lib/infra/logger";

export type QualityBand = "excellent" | "very_good" | "good" | "fair" | "poor";
export type ExperimentGroup = "guidance_on" | "guidance_off";

type QualityGroupAggregate = {
  group: ExperimentGroup | "unknown";
  events: number;
  avg_score: number;
  avg_repeated_detected: number;
  avg_repeated_avoided: number;
  avg_unnecessary: number;
  avg_turns_saved: number;
  guidance_usage_rate: number;
};

type QualityDailyPoint = {
  day: string; // YYYY-MM-DD
  events: number;
  avg_score: number;
};

type QualityCountPoint = {
  key: string;
  events: number;
  share: number; // 0..100
};

type QualityDailyKeyPoint = {
  day: string;
  key: string;
  events: number;
};

export type SofiaQualityDashboard = {
  has_data: boolean;
  window_days: number;
  total_events: number;
  avg_score: number;
  band_distribution: Record<QualityBand, number>;
  avg_repeated_detected: number;
  avg_repeated_avoided: number;
  avg_unnecessary: number;
  avg_turns_saved: number;
  guidance_usage_rate: number;
  by_group: QualityGroupAggregate[];
  daily: QualityDailyPoint[];
  // PR-019 additions.
  unknown_intent_rate: number; // 0..100
  handoff_rate: number; // 0..100
  top_intents: QualityCountPoint[];
  top_journeys: QualityCountPoint[];
  intent_trend: QualityDailyKeyPoint[];
  journey_trend: QualityDailyKeyPoint[];
};

type Row = {
  created_at: string;
  experiment_group: string | null;
  score: number | null;
  quality_band: string | null;
  repeated_questions_detected: number | null;
  repeated_questions_avoided: number | null;
  unnecessary_questions: number | null;
  estimated_turns_saved: number | null;
  guidance_used: boolean | null;
  intent: string | null;
  journey_stage: string | null;
};

const BANDS: QualityBand[] = ["excellent", "very_good", "good", "fair", "poor"];

function emptyDashboard(windowDays: number): SofiaQualityDashboard {
  return {
    has_data: false,
    window_days: windowDays,
    total_events: 0,
    avg_score: 0,
    band_distribution: { excellent: 0, very_good: 0, good: 0, fair: 0, poor: 0 },
    avg_repeated_detected: 0,
    avg_repeated_avoided: 0,
    avg_unnecessary: 0,
    avg_turns_saved: 0,
    guidance_usage_rate: 0,
    by_group: [],
    daily: [],
    unknown_intent_rate: 0,
    handoff_rate: 0,
    top_intents: [],
    top_journeys: [],
    intent_trend: [],
    journey_trend: [],
  };
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sum = nums.reduce((a, b) => a + b, 0);
  return Math.round((sum / nums.length) * 100) / 100;
}

function topCounts(rows: Row[], key: "intent" | "journey_stage", limit = 5): QualityCountPoint[] {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const v = r[key];
    if (!v) continue;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const total = rows.length || 1;
  return [...counts.entries()]
    .map(([k, n]) => ({ key: k, events: n, share: Math.round((n / total) * 10000) / 100 }))
    .sort((a, b) => b.events - a.events)
    .slice(0, limit);
}

function dailyByKey(rows: Row[], key: "intent" | "journey_stage"): QualityDailyKeyPoint[] {
  const acc = new Map<string, number>(); // `${day}|${value}` -> count
  for (const r of rows) {
    const day = (r.created_at ?? "").slice(0, 10);
    const v = r[key];
    if (!day || !v) continue;
    const k = `${day}|${v}`;
    acc.set(k, (acc.get(k) ?? 0) + 1);
  }
  return [...acc.entries()]
    .map(([k, events]) => {
      const [day, value] = k.split("|");
      return { day, key: value, events };
    })
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

export const getSofiaQualityDashboard = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((input: { windowDays?: number } | undefined) => ({
    windowDays: Math.min(90, Math.max(1, Math.round(input?.windowDays ?? 14))),
  }))
  .handler(async ({ data, context }): Promise<SofiaQualityDashboard> => {
    await assertSuperAdmin(context);

    const since = new Date(Date.now() - data.windowDays * 24 * 60 * 60 * 1000).toISOString();

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error } = await lerTudoPorId<Row>(() =>
      supabaseAdmin
        .from("sofia_quality_events")
        .select(
          "id, created_at, experiment_group, score, quality_band, repeated_questions_detected, repeated_questions_avoided, unnecessary_questions, estimated_turns_saved, guidance_used, intent, journey_stage",
        )
        .eq("event_name", "conversation_quality_finished")
        .gte("created_at", since),
    );

    if (rows === null) {
      logger.error("[sofia-qualidade] falha ao ler os eventos", error);
      return emptyDashboard(data.windowDays);
    }
    if (rows.length === 0) return emptyDashboard(data.windowDays);

    const scores = rows.map((r) => r.score ?? 0);
    const guidanceCount = rows.filter((r) => r.guidance_used === true).length;

    const bandDist: Record<QualityBand, number> = {
      excellent: 0,
      very_good: 0,
      good: 0,
      fair: 0,
      poor: 0,
    };
    for (const r of rows) {
      const b = r.quality_band as QualityBand | null;
      if (b && BANDS.includes(b)) bandDist[b] += 1;
    }

    const groups: Array<ExperimentGroup | "unknown"> = ["guidance_on", "guidance_off", "unknown"];
    const by_group: QualityGroupAggregate[] = groups
      .map((g) => {
        const subset = rows.filter((r) => {
          if (g === "unknown") return r.experiment_group == null;
          return r.experiment_group === g;
        });
        if (subset.length === 0) return null;
        return {
          group: g,
          events: subset.length,
          avg_score: avg(subset.map((r) => r.score ?? 0)),
          avg_repeated_detected: avg(subset.map((r) => r.repeated_questions_detected ?? 0)),
          avg_repeated_avoided: avg(subset.map((r) => r.repeated_questions_avoided ?? 0)),
          avg_unnecessary: avg(subset.map((r) => r.unnecessary_questions ?? 0)),
          avg_turns_saved: avg(subset.map((r) => r.estimated_turns_saved ?? 0)),
          guidance_usage_rate:
            Math.round(
              (subset.filter((r) => r.guidance_used === true).length / subset.length) * 10000,
            ) / 100,
        };
      })
      .filter((x): x is QualityGroupAggregate => x !== null);

    const byDay = new Map<string, number[]>();
    for (const r of rows) {
      const day = (r.created_at ?? "").slice(0, 10);
      if (!day) continue;
      const arr = byDay.get(day) ?? [];
      arr.push(r.score ?? 0);
      byDay.set(day, arr);
    }
    const daily: QualityDailyPoint[] = [...byDay.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([day, arr]) => ({ day, events: arr.length, avg_score: avg(arr) }));

    // PR-019: intent / journey aggregates.
    const total = rows.length;
    const unknownCount = rows.filter((r) => r.intent === "unknown").length;
    const handoffCount = rows.filter(
      (r) => r.intent === "human_handoff" || r.journey_stage === "handoff",
    ).length;

    return {
      has_data: true,
      window_days: data.windowDays,
      total_events: total,
      avg_score: avg(scores),
      band_distribution: bandDist,
      avg_repeated_detected: avg(rows.map((r) => r.repeated_questions_detected ?? 0)),
      avg_repeated_avoided: avg(rows.map((r) => r.repeated_questions_avoided ?? 0)),
      avg_unnecessary: avg(rows.map((r) => r.unnecessary_questions ?? 0)),
      avg_turns_saved: avg(rows.map((r) => r.estimated_turns_saved ?? 0)),
      guidance_usage_rate: Math.round((guidanceCount / total) * 10000) / 100,
      by_group,
      daily,
      unknown_intent_rate: Math.round((unknownCount / total) * 10000) / 100,
      handoff_rate: Math.round((handoffCount / total) * 10000) / 100,
      top_intents: topCounts(rows, "intent"),
      top_journeys: topCounts(rows, "journey_stage"),
      intent_trend: dailyByKey(rows, "intent"),
      journey_trend: dailyByKey(rows, "journey_stage"),
    };
  });
