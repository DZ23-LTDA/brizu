// Server-only observability helper: structured error logging + DB persistence.
// Use in catch blocks of payments, webhooks, agenda. Best-effort: never throws.
import { logger as baseLogger } from "@/lib/infra/logger";

const SENSITIVE_KEYS =
  /^(authorization|cookie|api[_-]?key|secret|token|password|cpf|cnpj|card|cvv|cvc|access_token|refresh_token)$/i;
const DIGIT_RUN = /\b\d{6,}\b/g;

function maskValue(v: unknown): unknown {
  if (v == null) return v;
  if (typeof v === "string") {
    if (v.length > 12 && /^[A-Za-z0-9._-]+$/.test(v)) return `${v.slice(0, 4)}…${v.slice(-2)}`;
    return v.replace(DIGIT_RUN, (m) => `${m.slice(0, 2)}***${m.slice(-2)}`);
  }
  if (Array.isArray(v)) return v.map(maskValue);
  if (typeof v === "object") return maskObject(v as Record<string, unknown>);
  return v;
}

function maskObject(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = SENSITIVE_KEYS.test(k) ? "[REDACTED]" : maskValue(v);
  }
  return out;
}

export type ErrorContext = {
  shopId?: string | null;
  userId?: string | null;
  payload?: unknown;
  extra?: Record<string, unknown>;
};

export async function reportError(
  scope: string,
  err: unknown,
  ctx: ErrorContext = {},
): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? (err.stack ?? null) : null;
  const safeContext = {
    ...(ctx.extra ? maskObject(ctx.extra) : {}),
    ...(ctx.payload !== undefined ? { payload: maskValue(ctx.payload) } : {}),
  };

  // Always emit structured console log (picked up by worker logs).
  try {
    baseLogger.error(scope, {
      level: "error",
      scope,
      message,
      shop_id: ctx.shopId ?? null,
      user_id: ctx.userId ?? null,
      context: safeContext,
      stack,
    });
  } catch {
    baseLogger.error(scope, message);
  }

  // Best-effort persistence — never throw.
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("error_logs").insert({
      scope,
      message: message.slice(0, 2000),
      stack: stack ? stack.slice(0, 8000) : null,
      context: safeContext as never,
      shop_id: ctx.shopId ?? null,
      user_id: ctx.userId ?? null,
    });
  } catch {
    // swallow — observability must never break the caller
  }
}

/**
 * Structured logger with secret redaction. Server-only.
 * All output is JSON for ingestion by Cloudflare Worker logs.
 * Never logs tokens, OTP codes, service-role keys, cookies, or auth headers.
 */
export const logger = {
  info(scope: string, message: string, context: Record<string, unknown> = {}) {
    baseLogger.info(scope, {
      level: "info",
      scope,
      message,
      context: maskObject(context),
      ts: new Date().toISOString(),
    });
  },
  warn(scope: string, message: string, context: Record<string, unknown> = {}) {
    baseLogger.warn(scope, {
      level: "warn",
      scope,
      message,
      context: maskObject(context),
      ts: new Date().toISOString(),
    });
  },
  error(scope: string, err: unknown, context: ErrorContext = {}) {
    return reportError(scope, err, context);
  },
};
