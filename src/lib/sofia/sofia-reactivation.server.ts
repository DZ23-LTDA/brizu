// Sofia Relationship Engine — Closed-loop Reactivation Tracking (PR-033).
//
// Best-effort, READ-ONLY aggregation that cross-references generated
// relationship hints with subsequent bookings to measure reactivation.
//
// SAFETY CONTRACT:
//  - Never sends WhatsApp, never creates campaigns, never alters state.
//  - Returns ONLY aggregates — no per-row PII surfaces upward.
//  - Trace events carry no PII (no phone, name, message, prompt, token).
//  - On error, returns an empty summary instead of throwing.

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerTudoPorId, lerTudoPorIdEmLotes } from "@/lib/comum/leitura-paginada";
import { logger } from "@/lib/infra/logger";

export type ReactivationUrgencyKey = "none" | "low" | "medium" | "high" | "critical";

export interface ReactivationByHintType {
  hint_type: string;
  generated: number;
  reactivated: number;
  reactivation_rate: number; // 0..100
  avg_days_to_return: number | null;
}

interface SofiaReactivationSummary {
  window_days: number;
  hints_generated: number;
  reactivations_detected: number;
  reactivations_skipped: number; // hints with no subsequent booking
  reactivation_rate: number; // 0..100
  avg_days_to_return: number | null;
  median_days_to_return: number | null;
  in_prediction_window: number; // reactivations whose return fell inside the predicted window
  prediction_window_accuracy: number; // 0..100 over reactivations
  by_hint_type: ReactivationByHintType[];
  by_urgency: Record<ReactivationUrgencyKey, number>;
  last_reactivation_at: string | null;
}

const REACTIVATION_WINDOW_DAYS = 30;
const LOOKBACK_DAYS = 30;
const DAY_MS = 86_400_000;

function emptySummary(windowDays: number): SofiaReactivationSummary {
  return {
    window_days: windowDays,
    hints_generated: 0,
    reactivations_detected: 0,
    reactivations_skipped: 0,
    reactivation_rate: 0,
    avg_days_to_return: null,
    median_days_to_return: null,
    in_prediction_window: 0,
    prediction_window_accuracy: 0,
    by_hint_type: [],
    by_urgency: { none: 0, low: 0, medium: 0, high: 0, critical: 0 },
    last_reactivation_at: null,
  };
}

interface HintRow {
  shop_id: string | null;
  customer_id: string | null;
  hint_type: string | null;
  priority: string | null;
  created_at: string | null;
  reason_code: string | null;
}

interface ApptRow {
  shop_id: string | null;
  client_id: string | null;
  created_at: string | null;
  starts_at: string | null;
}

function priorityToUrgency(priority: string | null): ReactivationUrgencyKey {
  switch (priority) {
    case "critical":
      return "critical";
    case "high":
      return "high";
    case "medium":
      return "medium";
    case "low":
      return "low";
    default:
      return "none";
  }
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Aggregate reactivations from generated relationship hints over the last
 * REACTIVATION_WINDOW_DAYS. Best-effort: returns an empty summary on any error.
 */
export async function computeReactivationSummary(
  tracer?: SofiaTracer,
): Promise<SofiaReactivationSummary> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const since = new Date(Date.now() - LOOKBACK_DAYS * DAY_MS).toISOString();

    const { data: rows, error: erroDasDicas } = await lerTudoPorId<HintRow>(() =>
      supabaseAdmin
        .from("sofia_relationship_hint_events")
        .select("id, shop_id, customer_id, hint_type, priority, created_at, reason_code")
        .eq("event_name", "relationship_hint_generated")
        .gte("created_at", since),
    );

    if (erroDasDicas) logger.error("[sofia-reativação] dicas não lidas", erroDasDicas);
    if (!rows || rows.length === 0) {
      return emptySummary(REACTIVATION_WINDOW_DAYS);
    }

    const summary = emptySummary(REACTIVATION_WINDOW_DAYS);
    summary.hints_generated = rows.length;

    // Collect unique (shop, customer) pairs to batch-query appointments.
    const pairs = new Map<string, { shop_id: string; customer_id: string }>();
    for (const h of rows) {
      if (!h.shop_id || !h.customer_id) continue;
      pairs.set(`${h.shop_id}:${h.customer_id}`, {
        shop_id: h.shop_id,
        customer_id: h.customer_id,
      });
    }

    // Batch query: appointments for these pairs in the lookback + window range.
    const apptSince = new Date(
      Date.now() - (LOOKBACK_DAYS + REACTIVATION_WINDOW_DAYS) * DAY_MS,
    ).toISOString();
    const customerIds = Array.from(new Set(Array.from(pairs.values()).map((p) => p.customer_id)));
    // em lotes de clientes: a lista inteira num endereço só passa do limite do servidor
    const { data: appointments, error: erroDasVisitas } = await lerTudoPorIdEmLotes<ApptRow>(
      customerIds,
      (lote) =>
        supabaseAdmin
          .from("appointments")
          .select("id, shop_id, client_id, created_at, starts_at")
          .in("client_id", lote)
          .gte("created_at", apptSince),
    );
    // sem as visitas, a taxa sairia zero: melhor não mostrar número nenhum
    if (erroDasVisitas) logger.error("[sofia-reativação] visitas não lidas", erroDasVisitas);
    if (!appointments) return emptySummary(REACTIVATION_WINDOW_DAYS);

    // Index appointments by pair for quick lookup.
    const apptIndex = new Map<string, number[]>(); // pair -> sorted booking ms
    for (const a of appointments) {
      if (!a.shop_id || !a.client_id || !a.created_at) continue;
      const key = `${a.shop_id}:${a.client_id}`;
      const t = Date.parse(a.created_at);
      if (!Number.isFinite(t)) continue;
      const arr = apptIndex.get(key) ?? [];
      arr.push(t);
      apptIndex.set(key, arr);
    }
    for (const arr of apptIndex.values()) arr.sort((a, b) => a - b);

    const byTypeMap = new Map<
      string,
      { generated: number; reactivated: number; daysSum: number; daysCount: number }
    >();
    const daysToReturn: number[] = [];
    let inWindowCount = 0;
    let lastReactivationMs: number | null = null;

    for (const h of rows) {
      if (!h.shop_id || !h.customer_id || !h.created_at) continue;
      const hintType = h.hint_type ?? "unknown";
      const urgency = priorityToUrgency(h.priority);
      summary.by_urgency[urgency] += 1;

      const bucket = byTypeMap.get(hintType) ?? {
        generated: 0,
        reactivated: 0,
        daysSum: 0,
        daysCount: 0,
      };
      bucket.generated += 1;

      const hintMs = Date.parse(h.created_at);
      const apptList = apptIndex.get(`${h.shop_id}:${h.customer_id}`);
      let reactivated = false;
      if (Number.isFinite(hintMs) && apptList && apptList.length > 0) {
        const windowEnd = hintMs + REACTIVATION_WINDOW_DAYS * DAY_MS;
        // Find first booking strictly after the hint, within window.
        const found = apptList.find((t) => t > hintMs && t <= windowEnd);
        if (found !== undefined) {
          reactivated = true;
          const days = Math.max(0, Math.round((found - hintMs) / DAY_MS));
          bucket.reactivated += 1;
          bucket.daysSum += days;
          bucket.daysCount += 1;
          daysToReturn.push(days);
          // Predicted window proxy: under-7d => "near now" hints; we count
          // reactivations within the recommended action window (≤ 14 days).
          if (days <= 14) inWindowCount += 1;
          if (lastReactivationMs === null || found > lastReactivationMs) {
            lastReactivationMs = found;
          }
        }
      }

      byTypeMap.set(hintType, bucket);

      if (!reactivated) summary.reactivations_skipped += 1;
      else summary.reactivations_detected += 1;
    }

    summary.reactivation_rate =
      summary.hints_generated > 0
        ? Math.round((summary.reactivations_detected / summary.hints_generated) * 1000) / 10
        : 0;

    if (daysToReturn.length > 0) {
      const sum = daysToReturn.reduce((a, b) => a + b, 0);
      summary.avg_days_to_return = Math.round((sum / daysToReturn.length) * 10) / 10;
      summary.median_days_to_return = median(daysToReturn);
    }
    summary.in_prediction_window = inWindowCount;
    summary.prediction_window_accuracy =
      summary.reactivations_detected > 0
        ? Math.round((inWindowCount / summary.reactivations_detected) * 1000) / 10
        : 0;

    summary.by_hint_type = Array.from(byTypeMap.entries())
      .map(([hint_type, b]) => ({
        hint_type,
        generated: b.generated,
        reactivated: b.reactivated,
        reactivation_rate:
          b.generated > 0 ? Math.round((b.reactivated / b.generated) * 1000) / 10 : 0,
        avg_days_to_return:
          b.daysCount > 0 ? Math.round((b.daysSum / b.daysCount) * 10) / 10 : null,
      }))
      .sort((a, b) => b.reactivated - a.reactivated);

    summary.last_reactivation_at = lastReactivationMs
      ? new Date(lastReactivationMs).toISOString()
      : null;

    tracer?.emit(
      summary.reactivations_detected > 0
        ? "relationship_reactivation_detected"
        : "relationship_reactivation_skipped",
      {
        window_days: summary.window_days,
        hints_generated: summary.hints_generated,
        reactivations_detected: summary.reactivations_detected,
        reactivation_rate: summary.reactivation_rate,
        prediction_window_accuracy: summary.prediction_window_accuracy,
      },
    );

    return summary;
  } catch {
    tracer?.emit("relationship_reactivation_skipped", {
      reason: "exception",
    });
    return emptySummary(REACTIVATION_WINDOW_DAYS);
  }
}
