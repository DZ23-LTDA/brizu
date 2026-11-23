/**
 * DZ23 Realtime Orchestration — HTTP Middleware for Request Correlation
 *
 * Wraps incoming HTTP requests to set request_id + correlation_id context.
 * Can be used as Nitro middleware or called directly from route handlers.
 */

import {
  createRequestContext,
  setRequestContext,
  getRequestContext,
  type RequestContext,
} from "./correlation.server";

/**
 * Middleware that sets up request context from HTTP headers.
 * Intended to run at the start of server request handlers.
 *
 * Usage in a route handler:
 *   const ctx = initRequestContext(request);
 *   // ctx is now available globally via getRequestContext()
 */
export function initRequestContext(
  request: Request,
  opts?: { tenantId?: string | null; source?: string },
) {
  const ctx = createRequestContext({
    headers: request.headers,
    tenantId: opts?.tenantId ?? null,
    source: opts?.source ?? request.headers.get("x-source") ?? "web",
  });
  setRequestContext(ctx);
  return ctx;
}

/**
 * Add correlation headers to an outgoing HTTP response.
 */
export function addCorrelationHeaders(response: Response, ctx: RequestContext): Response {
  response.headers.set("x-request-id", ctx.requestId);
  response.headers.set("x-correlation-id", ctx.correlationId);
  return response;
}
