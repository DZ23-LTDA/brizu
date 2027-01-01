// Sofia Relationship Engine — Return Prediction Drift Analytics (PR-034).
//
// Aggregates only. Cross-references historical predictions in
// `public.sofia_return_predictions` with subsequent visits in `appointments`
// to estimate prediction accuracy, mean/median error in days, in-window
// hit rate, and a normalized drift score.
//
// SAFETY CONTRACT:
//  - Reads only opaque fields (ids, dates, enums, numbers). Never PII.
//  - Returns aggregates only — no individual records.
//  - Best-effort: any failure returns an empty summary.

import { lerTudoPorId, lerTudoPorIdEmLotes } from "@/lib/comum/leitura-paginada";
import { logger } from "@/lib/infra/logger";

const DAY_MS = 86_400_000;

interface ReturnDriftSummary {
  /** uma leitura falhou: os números não são o retrato da loja */
  incompleto?: boolean;
  window_days: number;
  total_predictions: number;
  evaluated_predictions: number;
  prediction_accuracy: number; // 0..100 — % evaluated whose actual visit fell within window
  average_error_days: number | null; // mean |predicted - actual|
  median_error_days: number | null;
  predictions_inside_window: number;
  predictions_outside_window: number;
  drift_score: number; // 0..100, lower = closer to ground truth
  /** Avg confidence (0..100) among evaluated predictions. */
  confidence_accuracy: number;
  by_urgency: Record<"none" | "low" | "medium" | "high" | "critical", number>;
  overdue_count: number;
  last_prediction_at: string | null;
}

function emptyDriftSummary(window: number = 90): ReturnDriftSummary {
  return {
    window_days: window,
    total_predictions: 0,
    evaluated_predictions: 0,
    prediction_accuracy: 0,
    average_error_days: null,
    median_error_days: null,
    predictions_inside_window: 0,
    predictions_outside_window: 0,
    drift_score: 0,
    confidence_accuracy: 0,
    by_urgency: { none: 0, low: 0, medium: 0, high: 0, critical: 0 },
    overdue_count: 0,
    last_prediction_at: null,
  };
}

interface PredictionRow {
  shop_id: string | null;
  customer_id: string | null;
  predicted_return_date: string | null;
  return_window_start: string | null;
  return_window_end: string | null;
  prediction_confidence: number | null;
  urgency: string | null;
  overdue: boolean | null;
  created_at: string | null;
}

interface ApptRow {
  shop_id: string | null;
  client_id: string | null;
  starts_at: string | null;
}

function parseDateOnly(s: string | null | undefined): number | null {
  if (!s) return null;
  const t = Date.parse(s.length === 10 ? `${s}T00:00:00Z` : s);
  return Number.isFinite(t) ? t : null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const arr = [...values].sort((a, b) => a - b);
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 === 0 ? (arr[mid - 1] + arr[mid]) / 2 : arr[mid];
}

/**
 * Compute drift aggregates over the last `windowDays` of predictions.
 * Never throws — returns an empty summary on any error.
 */
export async function computeReturnDriftSummary(
  windowDays: number = 90,
  shopId: string | null = null,
): Promise<ReturnDriftSummary> {
  const out = emptyDriftSummary(windowDays);
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const sinceIso = new Date(Date.now() - windowDays * DAY_MS).toISOString();

    const { data: rows, error: erroDasPrevisoes } = await lerTudoPorId<PredictionRow>(() => {
      const q = supabaseAdmin
        .from("sofia_return_predictions")
        .select(
          "id, shop_id, customer_id, predicted_return_date, return_window_start, return_window_end, prediction_confidence, urgency, overdue, created_at",
        )
        .gte("created_at", sinceIso);
      return shopId ? q.eq("shop_id", shopId) : q;
    });

    if (erroDasPrevisoes) logger.error("[sofia-retorno] previsões não lidas", erroDasPrevisoes);
    if (erroDasPrevisoes) out.incompleto = true;
    if (!rows || rows.length === 0) return out;

    out.total_predictions = rows.length;

    // Aggregate urgency + overdue + last_prediction_at — these don't need appointments.
    let lastTs: number | null = null;
    const customersByShop = new Map<string, Set<string>>();
    for (const r of rows) {
      if (r.urgency && r.urgency in out.by_urgency) {
        (out.by_urgency as Record<string, number>)[r.urgency] += 1;
      }
      if (r.overdue === true) out.overdue_count += 1;
      if (r.created_at) {
        const t = Date.parse(r.created_at);
        if (Number.isFinite(t) && (lastTs === null || t > lastTs)) lastTs = t;
      }
      if (r.shop_id && r.customer_id) {
        let set = customersByShop.get(r.shop_id);
        if (!set) {
          set = new Set();
          customersByShop.set(r.shop_id, set);
        }
        set.add(r.customer_id);
      }
    }
    out.last_prediction_at = lastTs ? new Date(lastTs).toISOString() : null;

    // sem teto de lojas: as visitas são lidas por cliente, em lotes
    if (customersByShop.size === 0) return out;

    const apptSinceIso = new Date(Date.now() - (windowDays + 180) * DAY_MS).toISOString();
    // só os clientes previstos, em lotes: as visitas de todos eles, sem corte
    const customerIds = Array.from(
      new Set(Array.from(customersByShop.values()).flatMap((s) => [...s])),
    );
    const { data: appts, error: erroDasVisitas } = await lerTudoPorIdEmLotes<ApptRow>(
      customerIds,
      (lote) =>
        supabaseAdmin
          .from("appointments")
          .select("id, shop_id, client_id, starts_at")
          .in("client_id", lote)
          .gte("starts_at", apptSinceIso),
    );

    if (erroDasVisitas) logger.error("[sofia-retorno] visitas não lidas", erroDasVisitas);
    if (erroDasVisitas) out.incompleto = true;
    if (!appts) return out;

    // Index visits by shop+customer (sorted asc).
    const visitsByKey = new Map<string, number[]>();
    for (const a of appts) {
      if (!a.shop_id || !a.client_id || !a.starts_at) continue;
      const ts = Date.parse(a.starts_at);
      if (!Number.isFinite(ts)) continue;
      const key = `${a.shop_id}::${a.client_id}`;
      const arr = visitsByKey.get(key) ?? [];
      arr.push(ts);
      visitsByKey.set(key, arr);
    }
    for (const arr of visitsByKey.values()) arr.sort((a, b) => a - b);

    const errors: number[] = [];
    let inside = 0;
    let outside = 0;
    let confSum = 0;
    let confCount = 0;

    for (const r of rows) {
      const predictedMs = parseDateOnly(r.predicted_return_date);
      const createdMs = r.created_at ? Date.parse(r.created_at) : null;
      if (!predictedMs || !r.shop_id || !r.customer_id) continue;
      const key = `${r.shop_id}::${r.customer_id}`;
      const visits = visitsByKey.get(key);
      if (!visits || visits.length === 0) continue;

      // Find the FIRST visit strictly after the prediction was created.
      const afterCreated = createdMs ?? 0;
      const actualMs = visits.find((v) => v > afterCreated);
      if (!actualMs) continue;

      const errDays = Math.round(Math.abs(actualMs - predictedMs) / DAY_MS);
      errors.push(errDays);

      const ws = parseDateOnly(r.return_window_start);
      const we = parseDateOnly(r.return_window_end);
      if (ws !== null && we !== null && actualMs >= ws && actualMs <= we) {
        inside += 1;
      } else {
        outside += 1;
      }

      if (r.prediction_confidence !== null && Number.isFinite(Number(r.prediction_confidence))) {
        confSum += Number(r.prediction_confidence);
        confCount += 1;
      }
    }

    out.evaluated_predictions = errors.length;
    out.predictions_inside_window = inside;
    out.predictions_outside_window = outside;

    if (errors.length > 0) {
      const avg = errors.reduce((a, b) => a + b, 0) / errors.length;
      out.average_error_days = Math.round(avg * 10) / 10;
      const med = median(errors);
      out.median_error_days = med !== null ? Math.round(med * 10) / 10 : null;

      const totalWindow = inside + outside;
      out.prediction_accuracy =
        totalWindow > 0 ? Math.round((inside / totalWindow) * 1000) / 10 : 0;

      // Drift score: normalize avg error against a 30-day reference. Clamp 0..100.
      const drift = Math.min(100, (avg / 30) * 100);
      out.drift_score = Math.round(drift * 10) / 10;
    }

    out.confidence_accuracy = confCount > 0 ? Math.round((confSum / confCount) * 10) / 10 : 0;

    return out;
  } catch {
    return emptyDriftSummary(windowDays);
  }
}
