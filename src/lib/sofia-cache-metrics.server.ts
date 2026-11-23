// Sofia Cache Metrics — PR-003.
// Per-request, in-memory metrics collector for the Sofia Turn Cache.
// Observability only — never changes any caching decision or AI behavior.
//
// Design contract:
//  - One collector per HTTP request (created in chat.ts).
//  - Counters are bounded (one slot per resource + tool); no unbounded growth.
//  - We also keep a small module-level "saved time" estimator: a running average
//    of `miss` loader latency per resource. On `hit`, we estimate that we saved
//    roughly that average ms — a coarse but cheap signal, never used to gate
//    behavior.
//  - Zero PII. Only resource names, tool names, counts and durations.
//  - Safe to disable: when `enabled === false` every method is a no-op.

export type CacheEventKind = "hit" | "miss" | "bypass" | "disabled" | "expired" | "invalidated";

type ResourceName = string;
type ToolName = string;

type PerResource = {
  hit: number;
  miss: number;
  bypass: number;
  disabled: number;
  expired: number;
  invalidated: number;
  load_time_ms_total: number; // sum of loader durations on miss/expired
  load_count: number;
  saved_time_ms_total: number; // estimated time saved on hits
};

type PerTool = {
  invocations: number;
  errors: number;
  execution_time_ms_total: number;
  max_ms: number;
};

// Module-level rolling average of miss-loader duration per resource.
// Used ONLY to estimate `saved_time_ms` on hits. Bounded map (size = number
// of allowed cache resources, currently 3).
const rollingAvgLoadMs = new Map<ResourceName, { n: number; mean: number }>();

function updateRollingAvg(resource: ResourceName, sample: number): void {
  const cur = rollingAvgLoadMs.get(resource);
  if (!cur) {
    rollingAvgLoadMs.set(resource, { n: 1, mean: sample });
    return;
  }
  // Cap sample window at 1000 to avoid drifting forever in a long-lived isolate.
  const n = Math.min(cur.n + 1, 1000);
  const mean = cur.mean + (sample - cur.mean) / n;
  rollingAvgLoadMs.set(resource, { n, mean });
}

function estimateSavedMs(resource: ResourceName): number {
  const cur = rollingAvgLoadMs.get(resource);
  if (!cur) return 0;
  return Math.round(cur.mean);
}

export type CacheMetricsScope = {
  shop_id?: string | null;
  thread_id?: string | null;
  persona?: string | null;
};

export type CacheMetricsSnapshot = {
  scope: CacheMetricsScope;
  request_total_time_ms: number;
  totals: {
    hit: number;
    miss: number;
    bypass: number;
    disabled: number;
    expired: number;
    invalidated: number;
    saved_time_ms: number;
    load_time_ms: number;
  };
  rates: {
    hit_rate: number;
    miss_rate: number;
    bypass_rate: number;
    disabled_rate: number;
  };
  by_resource: Record<
    ResourceName,
    PerResource & {
      hit_rate: number;
      avg_load_ms: number;
    }
  >;
  by_tool: Record<ToolName, PerTool & { avg_ms: number }>;
};

export type SofiaCacheMetrics = {
  readonly enabled: boolean;
  recordCacheEvent(kind: CacheEventKind, resource: ResourceName, loadTimeMs?: number): void;
  recordToolExecution(tool: ToolName, ms: number, ok: boolean): void;
  snapshot(): CacheMetricsSnapshot;
};

export function createCacheMetrics(
  scope: CacheMetricsScope,
  opts: { enabled?: boolean } = {},
): SofiaCacheMetrics {
  const enabled = opts.enabled ?? true;
  const startedAt = Date.now();
  const byResource = new Map<ResourceName, PerResource>();
  const byTool = new Map<ToolName, PerTool>();

  function ensureResource(name: ResourceName): PerResource {
    let r = byResource.get(name);
    if (!r) {
      r = {
        hit: 0,
        miss: 0,
        bypass: 0,
        disabled: 0,
        expired: 0,
        invalidated: 0,
        load_time_ms_total: 0,
        load_count: 0,
        saved_time_ms_total: 0,
      };
      byResource.set(name, r);
    }
    return r;
  }

  function ensureTool(name: ToolName): PerTool {
    let t = byTool.get(name);
    if (!t) {
      t = { invocations: 0, errors: 0, execution_time_ms_total: 0, max_ms: 0 };
      byTool.set(name, t);
    }
    return t;
  }

  return {
    enabled,
    recordCacheEvent(kind, resource, loadTimeMs) {
      if (!enabled) return;
      const r = ensureResource(resource);
      r[kind] += 1;
      if (kind === "miss" || kind === "expired") {
        if (typeof loadTimeMs === "number" && loadTimeMs >= 0) {
          r.load_time_ms_total += loadTimeMs;
          r.load_count += 1;
          updateRollingAvg(resource, loadTimeMs);
        }
      } else if (kind === "hit") {
        r.saved_time_ms_total += estimateSavedMs(resource);
      }
    },
    recordToolExecution(tool, ms, ok) {
      if (!enabled) return;
      const t = ensureTool(tool);
      t.invocations += 1;
      if (!ok) t.errors += 1;
      t.execution_time_ms_total += Math.max(0, ms);
      if (ms > t.max_ms) t.max_ms = ms;
    },
    snapshot(): CacheMetricsSnapshot {
      let hit = 0,
        miss = 0,
        bypass = 0,
        disabled = 0,
        expired = 0,
        invalidated = 0,
        saved = 0,
        load = 0;
      const by_resource: CacheMetricsSnapshot["by_resource"] = {};
      for (const [name, r] of byResource) {
        hit += r.hit;
        miss += r.miss;
        bypass += r.bypass;
        disabled += r.disabled;
        expired += r.expired;
        invalidated += r.invalidated;
        saved += r.saved_time_ms_total;
        load += r.load_time_ms_total;
        const totalLookups = r.hit + r.miss + r.bypass + r.disabled + r.expired;
        by_resource[name] = {
          ...r,
          hit_rate: totalLookups > 0 ? r.hit / totalLookups : 0,
          avg_load_ms: r.load_count > 0 ? r.load_time_ms_total / r.load_count : 0,
        };
      }
      const lookups = hit + miss + bypass + disabled + expired;
      const by_tool: CacheMetricsSnapshot["by_tool"] = {};
      for (const [name, t] of byTool) {
        by_tool[name] = {
          ...t,
          avg_ms: t.invocations > 0 ? t.execution_time_ms_total / t.invocations : 0,
        };
      }
      return {
        scope,
        request_total_time_ms: Date.now() - startedAt,
        totals: {
          hit,
          miss,
          bypass,
          disabled,
          expired,
          invalidated,
          saved_time_ms: saved,
          load_time_ms: load,
        },
        rates: {
          hit_rate: lookups > 0 ? hit / lookups : 0,
          miss_rate: lookups > 0 ? miss / lookups : 0,
          bypass_rate: lookups > 0 ? bypass / lookups : 0,
          disabled_rate: lookups > 0 ? disabled / lookups : 0,
        },
        by_resource,
        by_tool,
      };
    },
  };
}

/** Dashboard-ready helper: returns a stable snapshot shape (PR-003 phase 5). */
export function buildDashboardSnapshot(metrics: SofiaCacheMetrics): CacheMetricsSnapshot {
  return metrics.snapshot();
}

/** Test/diagnostic only. */
export function __resetCacheMetricsForTests(): void {
  rollingAvgLoadMs.clear();
}
