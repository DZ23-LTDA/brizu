// Sofia Manager — Timeseries Aggregator (PR-042).
//
// Pure helpers over persisted `sofia_manager_snapshots` rows. Builds
// aggregated timeline metrics (no PII, no per-customer fields).
//
// Pure module: pass rows in, get aggregates out. I/O lives in the caller.

export interface ManagerSnapshotRow {
  created_at: string;
  overall_score: number | null;
  overall_status: string | null;
  relationship_score: number | null;
  sales_score: number | null;
  concierge_score: number | null;
  ai_score: number | null;
  booking_score: number | null;
  conversation_score: number | null;
  cache_score: number | null;
  alerts_count: number | null;
}

export interface ManagerTrendPoint {
  day: string; // YYYY-MM-DD (UTC)
  avg_score: number;
  samples: number;
}

export interface ManagerModuleTrend {
  module: "relationship" | "sales" | "concierge" | "ai" | "booking" | "conversation" | "cache";
  current_avg: number; // last day with data
  previous_avg: number; // prior period of same span
  delta: number; // current - previous
  direction: "up" | "down" | "flat";
}

export interface ManagerTimeseries {
  has_data: boolean;
  total_snapshots: number;
  best_score: number;
  worst_score: number;
  avg_score: number; // overall avg in window
  weekly_trend: "up" | "down" | "flat";
  weekly_delta: number;
  daily: ManagerTrendPoint[];
  moving_avg_7d: ManagerTrendPoint[]; // simple moving average over 7 days
  module_trends: ManagerModuleTrend[];
  alerts_total: number;
}

function dayKey(iso: string): string {
  // Use UTC day bucket; rows are timestamptz.
  return iso.slice(0, 10);
}

function direction(delta: number): "up" | "down" | "flat" {
  if (delta > 0.5) return "up";
  if (delta < -0.5) return "down";
  return "flat";
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sum = nums.reduce((acc, v) => acc + v, 0);
  return Math.round((sum / nums.length) * 10) / 10;
}

function moduleAvg(rows: ManagerSnapshotRow[], key: keyof ManagerSnapshotRow): number {
  const vals = rows
    .map((r) => r[key])
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return avg(vals);
}

const MODULES: ReadonlyArray<{
  module: ManagerModuleTrend["module"];
  field: keyof ManagerSnapshotRow;
}> = [
  { module: "relationship", field: "relationship_score" },
  { module: "sales", field: "sales_score" },
  { module: "concierge", field: "concierge_score" },
  { module: "ai", field: "ai_score" },
  { module: "booking", field: "booking_score" },
  { module: "conversation", field: "conversation_score" },
  { module: "cache", field: "cache_score" },
];

/**
 * Builds the manager timeline aggregates from a list of snapshot rows.
 * Input rows should be ordered by `created_at ASC`.
 */
export function buildManagerTimeseries(rows: ManagerSnapshotRow[]): ManagerTimeseries {
  const safe = rows.filter((r) => typeof r.overall_score === "number");
  if (safe.length === 0) {
    return {
      has_data: false,
      total_snapshots: 0,
      best_score: 0,
      worst_score: 0,
      avg_score: 0,
      weekly_trend: "flat",
      weekly_delta: 0,
      daily: [],
      moving_avg_7d: [],
      module_trends: [],
      alerts_total: 0,
    };
  }

  const scores = safe.map((r) => r.overall_score as number);
  const best = Math.max(...scores);
  const worst = Math.min(...scores);
  const avgScore = avg(scores);
  const alertsTotal = safe.reduce(
    (acc, r) => acc + (typeof r.alerts_count === "number" ? r.alerts_count : 0),
    0,
  );

  // Daily aggregation
  const buckets = new Map<string, number[]>();
  for (const r of safe) {
    const k = dayKey(r.created_at);
    const arr = buckets.get(k) ?? [];
    arr.push(r.overall_score as number);
    buckets.set(k, arr);
  }
  const daily: ManagerTrendPoint[] = Array.from(buckets.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, vals]) => ({
      day,
      avg_score: avg(vals),
      samples: vals.length,
    }));

  // 7-day moving average
  const moving: ManagerTrendPoint[] = daily.map((_, i) => {
    const slice = daily.slice(Math.max(0, i - 6), i + 1);
    return {
      day: daily[i].day,
      avg_score: avg(slice.map((p) => p.avg_score)),
      samples: slice.reduce((acc, p) => acc + p.samples, 0),
    };
  });

  // Weekly trend: last 7 days vs previous 7
  const last7 = daily.slice(-7).map((p) => p.avg_score);
  const prev7 = daily.slice(-14, -7).map((p) => p.avg_score);
  const weeklyDelta = Math.round((avg(last7) - avg(prev7)) * 10) / 10;

  // Per-module trends: split rows in two halves
  const half = Math.floor(safe.length / 2);
  const earlier = safe.slice(0, Math.max(1, half));
  const later = safe.slice(half);
  const module_trends: ManagerModuleTrend[] = MODULES.map(({ module, field }) => {
    const current = moduleAvg(later, field);
    const previous = moduleAvg(earlier, field);
    const delta = Math.round((current - previous) * 10) / 10;
    return {
      module,
      current_avg: current,
      previous_avg: previous,
      delta,
      direction: direction(delta),
    };
  });

  return {
    has_data: true,
    total_snapshots: safe.length,
    best_score: best,
    worst_score: worst,
    avg_score: avgScore,
    weekly_trend: direction(weeklyDelta),
    weekly_delta: weeklyDelta,
    daily,
    moving_avg_7d: moving,
    module_trends,
    alerts_total: alertsTotal,
  };
}
