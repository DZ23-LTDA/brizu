// Sofia Turn Cache — MVP (PR-001).
// Caches ONLY stable, low-risk resources per (shop_id, thread_id) for a short TTL.
// NEVER caches: availability, slots, appointments, payments, bookings, loyalty
// balances, blocks, financials, or any time-sensitive operational data.
//
// Activation: SOFIA_TURN_CACHE=true.  When disabled, getOrLoad() always calls
// the loader and returns its value (full bypass — zero behavior change).
//
// Storage: in-memory Map at module scope. On Cloudflare Workers, isolates are
// ephemeral and per-region; this is intentional — the cache is a best-effort
// optimization, not a source of truth. Multi-tenant isolation is enforced by
// including shop_id and thread_id in every key.
import { createHash } from "crypto";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import type { SofiaTracer } from "@/lib/sofia-trace.server";
import type { SofiaCacheMetrics } from "@/lib/sofia-cache-metrics.server";

export type SofiaCacheableResource = "services" | "professionals" | "shop_basic";

// Hard allow-list — adding a resource here requires a security review.
const ALLOWED_RESOURCES: ReadonlySet<SofiaCacheableResource> = new Set([
  "services",
  "professionals",
  "shop_basic",
]);

// Resources explicitly FORBIDDEN from this cache. Kept here as documentation
// and as a defensive check for future contributors.
export const FORBIDDEN_RESOURCES = [
  "availability",
  "slots",
  "appointments",
  "bookings",
  "payments",
  "comandas",
  "loyalty_balance",
  "blocks",
  "financial",
] as const;

const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes

type Entry = {
  value: unknown;
  expiresAt: number;
};

const store = new Map<string, Entry>();

export function isTurnCacheEnabled(): boolean {
  return lerAmbiente("SOFIA_TURN_CACHE") === "true";
}

export type TurnCacheScope = {
  shopId: string | null | undefined;
  threadId: string | null | undefined;
};

function buildKey(
  scope: TurnCacheScope,
  resource: SofiaCacheableResource,
  subKey?: string | null,
): string | null {
  if (!scope.shopId || !scope.threadId) return null;
  const suffix = subKey ? `:${subKey}` : "";
  return `sofia:turn:${scope.shopId}:${scope.threadId}:${resource}${suffix}`;
}

function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

type CacheStatus = "hit" | "miss" | "bypass" | "disabled" | "expired" | "invalidated";

function emit(
  tracer: SofiaTracer | null,
  status: CacheStatus,
  resource: SofiaCacheableResource,
  key: string | null,
  extra: { reason?: string; load_time_ms?: number; saved_time_ms?: number } = {},
) {
  if (!tracer) return;
  tracer.emit("tool_finished", {
    category: "sofia_turn_cache",
    cache_status: status,
    cached_resource: resource,
    cache_scope: "shop+thread",
    cache_key_hash: key ? hashKey(key) : null,
    ttl_seconds: Math.round(DEFAULT_TTL_MS / 1000),
    reason: extra.reason ?? null,
    load_time_ms: extra.load_time_ms ?? null,
    saved_time_ms: extra.saved_time_ms ?? null,
  });
}

export type GetOrLoadOptions<T> = {
  scope: TurnCacheScope;
  resource: SofiaCacheableResource;
  loader: () => Promise<T>;
  tracer?: SofiaTracer | null;
  metrics?: SofiaCacheMetrics | null;
  ttlMs?: number;
  /** Optional sub-key (e.g. service id) to scope the cache entry to a specific row. */
  subKey?: string | null;
};

/**
 * Returns a cached value when SOFIA_TURN_CACHE is on, the scope is fully
 * qualified (shop_id + thread_id), and a fresh entry exists. Otherwise calls
 * the loader, stores the result, and returns it.
 *
 * Safety contract:
 *  - Cache is keyed by shop_id + thread_id (+ optional subKey) — no
 *    cross-tenant, cross-thread, or cross-row leakage.
 *  - Resource must be on the ALLOWED_RESOURCES list (services/professionals/shop_basic).
 *  - On loader error, the cache is NOT populated and the error propagates.
 */
export async function getOrLoad<T>(opts: GetOrLoadOptions<T>): Promise<T> {
  const {
    scope,
    resource,
    loader,
    tracer = null,
    metrics = null,
    ttlMs = DEFAULT_TTL_MS,
    subKey = null,
  } = opts;

  if (!ALLOWED_RESOURCES.has(resource)) {
    emit(tracer, "bypass", resource, null, { reason: "resource_not_allowed" });
    metrics?.recordCacheEvent("bypass", resource);
    return loader();
  }

  if (!isTurnCacheEnabled()) {
    emit(tracer, "disabled", resource, null, { reason: "flag_off" });
    metrics?.recordCacheEvent("disabled", resource);
    return loader();
  }

  const key = buildKey(scope, resource, subKey);
  if (!key) {
    emit(tracer, "bypass", resource, null, { reason: "missing_scope" });
    metrics?.recordCacheEvent("bypass", resource);
    return loader();
  }

  const now = Date.now();
  const existing = store.get(key);
  if (existing && existing.expiresAt > now) {
    emit(tracer, "hit", resource, key);
    metrics?.recordCacheEvent("hit", resource);
    return existing.value as T;
  }

  // Distinguish a true miss (no entry) from an expired entry (TTL elapsed) —
  // both still trigger a load, but they tell different stories about TTL tuning.
  const status: CacheStatus = existing ? "expired" : "miss";
  const t0 = Date.now();
  const value = await loader();
  const loadTimeMs = Date.now() - t0;
  store.set(key, { value, expiresAt: now + ttlMs });
  emit(tracer, status, resource, key, { load_time_ms: loadTimeMs });
  metrics?.recordCacheEvent(status, resource, loadTimeMs);
  return value;
}

/** Drops every entry for a given (shop, thread) scope. */
export function invalidateScope(
  scope: TurnCacheScope,
  opts: { tracer?: SofiaTracer | null; metrics?: SofiaCacheMetrics | null } = {},
): number {
  if (!scope.shopId || !scope.threadId) return 0;
  const prefix = `sofia:turn:${scope.shopId}:${scope.threadId}:`;
  let dropped = 0;
  for (const k of store.keys()) {
    if (k.startsWith(prefix)) {
      store.delete(k);
      dropped += 1;
    }
  }
  if (dropped > 0) {
    // Resource is reported as a wildcard ("*") for scope invalidation —
    // observability only, never affects decisions.
    emit(opts.tracer ?? null, "invalidated", "professionals", null, {
      reason: `scope:${dropped}`,
    });
    opts.metrics?.recordCacheEvent("invalidated", "professionals");
  }
  return dropped;
}

/** Drops a single resource for a given scope (optionally a single subKey). */
export function invalidateResource(
  scope: TurnCacheScope,
  resource: SofiaCacheableResource,
  subKey?: string | null,
  opts: { tracer?: SofiaTracer | null; metrics?: SofiaCacheMetrics | null } = {},
): boolean {
  const key = buildKey(scope, resource, subKey ?? null);
  if (!key) return false;
  const ok = store.delete(key);
  if (ok) {
    emit(opts.tracer ?? null, "invalidated", resource, key);
    opts.metrics?.recordCacheEvent("invalidated", resource);
  }
  return ok;
}

/** Test/diagnostic only. */
export function __resetTurnCacheForTests(): void {
  store.clear();
}
