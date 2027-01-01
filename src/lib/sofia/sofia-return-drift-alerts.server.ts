// Sofia Relationship Engine — Return Drift Degradation Alerts (PR-036).
//
// Operational monitoring only. Reads aggregated drift snapshots, compares
// the two most recent snapshots per shop, generates internal alerts when
// thresholds are crossed, and persists an aggregated summary in
// `public.platform_notifications` (kind = `sofia_return_drift_alert`).
//
// SAFETY CONTRACT
//  - Never sends WhatsApp / email / campaign / automation.
//  - Never persists PII. Only ids, dates, enums, numbers and counts.
//  - Best-effort: failures are isolated and traced; never throws.
//  - Read-only against `sofia_return_drift_snapshots`.

import { createSofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { lerTudoPorId } from "@/lib/comum/leitura-paginada";
import { logger } from "@/lib/infra/logger";

const DAY_MS = 86_400_000;

/** Centralized thresholds (all percentages on a 0..100 scale). */
const RETURN_DRIFT_ALERT_THRESHOLDS = {
  /** drift_score worsening (current - previous) considered degradation. */
  drift_worsening_delta: 20,
  /** prediction_accuracy drop (previous - current) considered alert. */
  accuracy_drop_delta: 15,
  /** overdue_count relative spike (current vs previous) — fraction (0.3 = 30%). */
  overdue_spike_pct: 0.3,
  /** Backtest considered stale when last snapshot older than this many days. */
  stale_backtest_days: 8,
  /** Minimum predictions before a shop is considered reliable. */
  min_predictions: 20,
  /** Lookback window for snapshots scan. */
  lookback_days: 30,
} as const;

type ReturnDriftAlertType =
  | "drift_degradation"
  | "accuracy_drop"
  | "overdue_spike"
  | "stale_backtest"
  | "backtest_failed"
  | "insufficient_predictions";

type ReturnDriftAlertSeverity = "info" | "warning" | "critical";

interface ReturnDriftAlert {
  alert_type: ReturnDriftAlertType;
  severity: ReturnDriftAlertSeverity;
  shop_id: string;
  reason_code: string;
  metric: {
    current: number | null;
    previous: number | null;
    delta: number | null;
    threshold: number;
  };
  observed_at: string;
}

interface ReturnDriftAlertEvaluation {
  evaluated_at: string;
  shops_evaluated: number;
  alerts_generated: number;
  by_type: Record<ReturnDriftAlertType, number>;
  by_severity: Record<ReturnDriftAlertSeverity, number>;
  worst_severity: ReturnDriftAlertSeverity | "none";
  stale_backtests: number;
  shops_in_degradation: number;
  accuracy_drops: number;
  overdue_spikes: number;
  status: "computed" | "partial" | "failed" | "no_data";
  duration_ms: number;
  alerts: ReturnDriftAlert[];
}

interface SnapshotRow {
  shop_id: string;
  computed_at: string;
  drift_score: number | null;
  prediction_accuracy: number | null;
  prediction_count: number | null;
  overdue_count: number | null;
  status: "computed" | "partial" | "failed" | null;
}

function emptyByType(): Record<ReturnDriftAlertType, number> {
  return {
    drift_degradation: 0,
    accuracy_drop: 0,
    overdue_spike: 0,
    stale_backtest: 0,
    backtest_failed: 0,
    insufficient_predictions: 0,
  };
}

function emptyBySeverity(): Record<ReturnDriftAlertSeverity, number> {
  return { info: 0, warning: 0, critical: 0 };
}

function emptyEvaluation(): ReturnDriftAlertEvaluation {
  return {
    evaluated_at: new Date().toISOString(),
    shops_evaluated: 0,
    alerts_generated: 0,
    by_type: emptyByType(),
    by_severity: emptyBySeverity(),
    worst_severity: "none",
    stale_backtests: 0,
    shops_in_degradation: 0,
    accuracy_drops: 0,
    overdue_spikes: 0,
    status: "no_data",
    duration_ms: 0,
    alerts: [],
  };
}

function severityRank(s: ReturnDriftAlertSeverity | "none"): number {
  if (s === "critical") return 3;
  if (s === "warning") return 2;
  if (s === "info") return 1;
  return 0;
}

function classifyStaleSeverity(days: number): ReturnDriftAlertSeverity {
  if (days >= 30) return "critical";
  if (days >= 14) return "warning";
  return "info";
}

function classifyAccuracyDrop(delta: number): ReturnDriftAlertSeverity {
  if (delta >= 30) return "critical";
  if (delta >= RETURN_DRIFT_ALERT_THRESHOLDS.accuracy_drop_delta) return "warning";
  return "info";
}

function classifyDriftWorsening(delta: number): ReturnDriftAlertSeverity {
  if (delta >= 40) return "critical";
  if (delta >= RETURN_DRIFT_ALERT_THRESHOLDS.drift_worsening_delta) return "warning";
  return "info";
}

export async function evaluateReturnDriftAlerts(): Promise<ReturnDriftAlertEvaluation> {
  const tracer = createSofiaTracer({ context: "return_drift_alerts" });
  const startedAt = Date.now();
  const out = emptyEvaluation();
  out.evaluated_at = new Date(startedAt).toISOString();

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const sinceIso = new Date(
      startedAt - RETURN_DRIFT_ALERT_THRESHOLDS.lookback_days * DAY_MS,
    ).toISOString();

    // os 30 dias inteiros: um teto de linhas deixava lojas sem avaliação
    const { data, error } = await lerTudoPorId<SnapshotRow>(() =>
      supabaseAdmin
        .from("sofia_return_drift_snapshots")
        .select(
          "id, shop_id, computed_at, drift_score, prediction_accuracy, prediction_count, overdue_count, status",
        )
        .gte("computed_at", sinceIso),
    );

    if (!data) {
      logger.error("[sofia-alertas] retratos não lidos", error);
      out.status = "failed";
      out.duration_ms = Date.now() - startedAt;
      tracer.emit("return_drift_alerts_evaluated", {
        status: "failed",
        reason_code: "snapshot_query_failed",
      });
      return out;
    }

    const rows = data.sort((a, b) => Date.parse(b.computed_at) - Date.parse(a.computed_at));
    if (rows.length === 0) {
      out.duration_ms = Date.now() - startedAt;
      tracer.emit("return_drift_alerts_evaluated", { status: "no_data" });
      return out;
    }

    // Group by shop (rows already DESC by computed_at)
    const byShop = new Map<string, SnapshotRow[]>();
    for (const r of rows) {
      const list = byShop.get(r.shop_id) ?? [];
      list.push(r);
      byShop.set(r.shop_id, list);
    }

    out.shops_evaluated = byShop.size;
    const now = startedAt;

    for (const [shopId, snaps] of byShop) {
      const current = snaps[0];
      const previous = snaps[1] ?? null;
      const observedAt = current.computed_at;

      const push = (
        alert_type: ReturnDriftAlertType,
        severity: ReturnDriftAlertSeverity,
        reason_code: string,
        metric: ReturnDriftAlert["metric"],
      ): void => {
        out.alerts.push({
          alert_type,
          severity,
          shop_id: shopId,
          reason_code,
          metric,
          observed_at: observedAt,
        });
        out.alerts_generated += 1;
        out.by_type[alert_type] += 1;
        out.by_severity[severity] += 1;
        if (severityRank(severity) > severityRank(out.worst_severity)) {
          out.worst_severity = severity;
        }
        tracer.emit("return_drift_alert_generated", {
          alert_type,
          severity,
          shop_count: 1,
          reason_code,
          threshold: metric.threshold,
        });
      };

      // 1) Backtest failed (latest)
      if (current.status === "failed") {
        push("backtest_failed", "critical", "latest_snapshot_failed", {
          current: null,
          previous: null,
          delta: null,
          threshold: 0,
        });
      }

      // 2) Stale backtest
      const ageDays = Math.floor((now - Date.parse(current.computed_at)) / DAY_MS);
      if (
        Number.isFinite(ageDays) &&
        ageDays >= RETURN_DRIFT_ALERT_THRESHOLDS.stale_backtest_days
      ) {
        out.stale_backtests += 1;
        push("stale_backtest", classifyStaleSeverity(ageDays), "snapshot_age_exceeded", {
          current: ageDays,
          previous: null,
          delta: null,
          threshold: RETURN_DRIFT_ALERT_THRESHOLDS.stale_backtest_days,
        });
      }

      // 3) Insufficient predictions (latest)
      const count = current.prediction_count ?? 0;
      if (count > 0 && count < RETURN_DRIFT_ALERT_THRESHOLDS.min_predictions) {
        push("insufficient_predictions", "info", "below_min_predictions", {
          current: count,
          previous: null,
          delta: null,
          threshold: RETURN_DRIFT_ALERT_THRESHOLDS.min_predictions,
        });
      }

      if (!previous) {
        tracer.emit("return_drift_alert_skipped", {
          reason_code: "no_previous_snapshot",
          shop_count: 1,
        });
        continue;
      }

      const curDrift = current.drift_score ?? 0;
      const prevDrift = previous.drift_score ?? 0;
      const driftDelta = curDrift - prevDrift;
      if (driftDelta >= RETURN_DRIFT_ALERT_THRESHOLDS.drift_worsening_delta) {
        out.shops_in_degradation += 1;
        push("drift_degradation", classifyDriftWorsening(driftDelta), "drift_score_worsened", {
          current: curDrift,
          previous: prevDrift,
          delta: driftDelta,
          threshold: RETURN_DRIFT_ALERT_THRESHOLDS.drift_worsening_delta,
        });
      }

      const curAcc = current.prediction_accuracy ?? 0;
      const prevAcc = previous.prediction_accuracy ?? 0;
      const accDrop = prevAcc - curAcc;
      if (accDrop >= RETURN_DRIFT_ALERT_THRESHOLDS.accuracy_drop_delta) {
        out.accuracy_drops += 1;
        push("accuracy_drop", classifyAccuracyDrop(accDrop), "prediction_accuracy_drop", {
          current: curAcc,
          previous: prevAcc,
          delta: accDrop,
          threshold: RETURN_DRIFT_ALERT_THRESHOLDS.accuracy_drop_delta,
        });
      }

      const curOver = current.overdue_count ?? 0;
      const prevOver = previous.overdue_count ?? 0;
      if (prevOver > 0) {
        const spike = (curOver - prevOver) / prevOver;
        if (spike >= RETURN_DRIFT_ALERT_THRESHOLDS.overdue_spike_pct) {
          out.overdue_spikes += 1;
          const sev: ReturnDriftAlertSeverity = spike >= 0.6 ? "critical" : "warning";
          push("overdue_spike", sev, "overdue_count_spike", {
            current: curOver,
            previous: prevOver,
            delta: Math.round(spike * 1000) / 10,
            threshold: RETURN_DRIFT_ALERT_THRESHOLDS.overdue_spike_pct * 100,
          });
        }
      }
    }

    out.status = "computed";
    out.duration_ms = Date.now() - startedAt;

    // Persist aggregated summary into platform_notifications (best-effort).
    try {
      const title =
        out.worst_severity === "none"
          ? "Return drift: sem alertas"
          : `Return drift: ${out.alerts_generated} alerta(s) [${out.worst_severity}]`;
      // o cliente do banco não estoura: a recusa vem em `error`
      const { error: erroAoGravar } = await supabaseAdmin.from("platform_notifications").insert({
        kind: "sofia_return_drift_alert",
        severity: out.worst_severity === "none" ? "info" : out.worst_severity,
        title,
        message: null,
        metadata: {
          evaluated_at: out.evaluated_at,
          shops_evaluated: out.shops_evaluated,
          alerts_generated: out.alerts_generated,
          by_type: out.by_type,
          by_severity: out.by_severity,
          worst_severity: out.worst_severity,
          stale_backtests: out.stale_backtests,
          shops_in_degradation: out.shops_in_degradation,
          accuracy_drops: out.accuracy_drops,
          overdue_spikes: out.overdue_spikes,
          thresholds: RETURN_DRIFT_ALERT_THRESHOLDS,
        },
      });
      if (erroAoGravar) out.status = "partial";
    } catch {
      out.status = "partial";
    }

    tracer.emit("return_drift_alerts_evaluated", {
      status: out.status,
      shops_evaluated: out.shops_evaluated,
      alerts_generated: out.alerts_generated,
      worst_severity: out.worst_severity,
    });

    return out;
  } catch {
    out.status = "failed";
    out.duration_ms = Date.now() - startedAt;
    tracer.emit("return_drift_alerts_evaluated", {
      status: "failed",
      reason_code: "unhandled",
    });
    return out;
  }
}
