/**
 * DZ23 Realtime Orchestration — Observability
 *
 * Structured logging with correlation_id/request_id + metrics counters.
 */

import { limparRegistro, limparTexto } from "@/lib/infra/limpar-dado-pessoal";

interface LogEntry {
  [key: string]: unknown;
}

const metrics: Map<string, number> = new Map();

/**
 * Log a structured event with correlation context.
 * In production, outputs JSON to stdout (picked up by Docker logs).
 */
export function logEvent(message: string, data?: LogEntry): void {
  gravar("info", message, data);
}

export function logError(message: string, error?: unknown, data?: LogEntry): void {
  gravar("error", message, data, { error });
}

export function logWarn(message: string, data?: LogEntry): void {
  gravar("warn", message, data);
}

function gravar(
  level: "info" | "warn" | "error",
  message: string,
  data?: LogEntry,
  erro?: LogEntry,
) {
  const timestamp = new Date().toISOString();
  const texto = limparTexto(message);
  // a mesma regra do registrador: a pilha só fora de produção, e nunca lança
  const limpo = limparRegistro({ ...erro, ...data }, !import.meta.env.PROD);
  const extras = typeof limpo === "string" ? { registro: limpo } : (limpo as LogEntry);
  if (import.meta.env.PROD) {
    const linha = JSON.stringify({ timestamp, level, message: texto, ...extras });
    console[level === "info" ? "log" : level](linha);
  } else {
    console[level](`[${timestamp}] [${level.toUpperCase()}] ${texto}`, extras);
  }
}

/**
 * Increment a metric counter.
 * Counters are ephemeral (per-process) and reset on restart.
 * For persistent metrics, use Supabase queries on outbox/dead_letter tables.
 */
export function metricCounter(name: string, value: number = 1): void {
  const current = metrics.get(name) ?? 0;
  metrics.set(name, current + value);
}

/**
 * Get current metric value.
 */
export function getMetric(name: string): number {
  return metrics.get(name) ?? 0;
}

/**
 * Get all metrics as a snapshot.
 */
export function getMetricsSnapshot(): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [key, value] of metrics.entries()) {
    result[key] = value;
  }
  return result;
}

/**
 * Metric names used across the system.
 */
export const METRICS = {
  EVENTS_EMITTED: "events_emitted",
  EVENT_EMIT_ERRORS: "event_emit_errors",
  OUTBOX_PROCESSED: "outbox_processed",
  OUTBOX_FAILED: "outbox_failed",
  OUTBOX_DEAD_LETTER: "outbox_dead_letter",
  OUTBOX_RETRY: "outbox_retry",
  REALTIME_DELIVERY_LATENCY: "realtime_delivery_latency_ms",
  GOOGLE_SYNC_SUCCESSES: "google_sync_successes",
  GOOGLE_SYNC_FAILURES: "google_sync_failures",
  WHATSAPP_BOOKING_SUCCESSES: "whatsapp_booking_successes",
  WHATSAPP_BOOKING_CONFLICTS: "whatsapp_booking_conflicts",
  IDEMPOTENCY_HITS: "idempotency_hits",
  DOUBLE_BOOKING_PREVENTED: "double_booking_prevented",
  PUSH_DISPATCHED: "push_dispatched",
  PUSH_FAILED: "push_failed",
} as const;
