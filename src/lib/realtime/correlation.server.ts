/**
 * DZ23 Realtime Orchestration — Correlation ID / Request ID
 *
 * Global middleware/helper for request tracing.
 * Propagates request_id and correlation_id across:
 * HTTP, server functions, RPC, logs, outbox, Google, WhatsApp, push.
 */

import { randomUUID } from "crypto";

export interface RequestContext {
  requestId: string;
  correlationId: string;
  tenantId: string | null;
  source: string;
  idempotencyKey: string | null;
}

const REQUEST_CONTEXT_KEY = "dz23_request_context";

/**
 * Create a new request context from incoming HTTP headers or server function call.
 * If no headers present, generates fresh IDs.
 */
export function createRequestContext(opts?: {
  headers?: Headers;
  tenantId?: string | null;
  source?: string;
  idempotencyKey?: string | null;
}): RequestContext {
  const headers = opts?.headers ?? new Headers();
  const requestId = headers.get("x-request-id") || headers.get("request-id") || randomUUID();
  const correlationId =
    headers.get("x-correlation-id") || headers.get("correlation-id") || requestId;
  const idempotencyKey = opts?.idempotencyKey ?? headers.get("idempotency-key") ?? null;

  return {
    requestId,
    correlationId,
    tenantId: opts?.tenantId ?? null,
    source: opts?.source ?? "web",
    idempotencyKey,
  };
}

/**
 * Propagate request context to outgoing HTTP headers (e.g., Google API, WhatsApp API).
 */
export function propagateHeaders(
  ctx: RequestContext,
  headers: Record<string, string> = {},
): Record<string, string> {
  return {
    ...headers,
    "x-request-id": ctx.requestId,
    "x-correlation-id": ctx.correlationId,
  };
}

/**
 * Store context in global (for server functions without HTTP context).
 */
export function setRequestContext(ctx: RequestContext): void {
  (globalThis as Record<string, unknown>)[REQUEST_CONTEXT_KEY] = ctx;
}

/**
 * Get the current request context (or create a default if none set).
 */
export function getRequestContext(): RequestContext {
  const ctx = (globalThis as Record<string, unknown>)[REQUEST_CONTEXT_KEY] as
    | RequestContext
    | undefined;
  if (ctx) return ctx;
  // Fallback: create a fresh context
  return createRequestContext({ source: "system" });
}

/**
 * Create a child context (e.g., for a sub-operation that shares correlation_id).
 */
export function createChildContext(
  parent: RequestContext,
  overrides?: Partial<Pick<RequestContext, "source" | "tenantId">>,
): RequestContext {
  return {
    requestId: randomUUID(),
    correlationId: parent.correlationId,
    tenantId: overrides?.tenantId ?? parent.tenantId,
    source: overrides?.source ?? parent.source,
    idempotencyKey: parent.idempotencyKey,
  };
}
