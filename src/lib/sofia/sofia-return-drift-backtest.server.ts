// Sofia Relationship Engine — Return Drift Backtesting & Snapshots (PR-035).
//
// Iterates over shops with recent return predictions, computes drift aggregates
// per shop, and persists an append-only snapshot in
// `public.sofia_return_drift_snapshots`. Aggregates only — no PII.
//
// SAFETY CONTRACT:
//  - Only ids/dates/enums/numbers are persisted. Never names, phones, messages.
//  - Best-effort per shop. Failures are isolated and logged via trace; the
//    global job never throws.

import { createSofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { computeReturnDriftSummary } from "@/lib/sofia/sofia-return-drift.server";
import { lerTudoPorId } from "@/lib/comum/leitura-paginada";
import { logger } from "@/lib/infra/logger";

const DAY_MS = 86_400_000;
const DEFAULT_WINDOW = 90;
const MAX_SHOPS_PER_RUN = 200;

interface DriftBacktestResult {
  shops_processed: number;
  /** ficaram para a próxima rodada */
  shops_deferred: number;
  snapshots_created: number;
  snapshots_failed: number;
  duration_ms: number;
  window_days: number;
  status: "computed" | "partial" | "failed";
}

/**
 * As lojas com previsão desde `desde`, ou nulo se a leitura falhar. Lê mil previsões por vez na ordem do
 * índice (shop_id, created_at) e recomeça DEPOIS da última loja vista: muitas lojas pequenas cabem numa
 * página, e de uma loja enorme só se lê a primeira.
 */
async function lojasComPrevisao(desde: string): Promise<string[] | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const lojas = new Set<string>();
  let ultima = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const { data, error } = await supabaseAdmin
      .from("sofia_return_predictions")
      .select("shop_id")
      .gte("created_at", desde)
      .gt("shop_id", ultima)
      .order("shop_id", { ascending: true })
      .limit(1000);
    if (error) logger.error("[sofia-backtest] lojas com previsão não lidas", error);
    if (error || !data) return null;
    const fim = data.at(-1);
    if (!fim) return [...lojas];
    for (const previsao of data) lojas.add(previsao.shop_id);
    ultima = fim.shop_id;
  }
}

export async function runReturnDriftBacktest(
  windowDays: number = DEFAULT_WINDOW,
): Promise<DriftBacktestResult> {
  const tracer = createSofiaTracer({ context: "return_drift_backtest" });
  const startedAt = Date.now();
  tracer.emit("return_drift_backtest_started", { window_days: windowDays });

  const result: DriftBacktestResult = {
    shops_processed: 0,
    shops_deferred: 0,
    snapshots_created: 0,
    snapshots_failed: 0,
    duration_ms: 0,
    window_days: windowDays,
    status: "computed",
  };

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const sinceIso = new Date(Date.now() - windowDays * DAY_MS).toISOString();

    // Discover shops with predictions in the window.
    const comPrevisao = await lojasComPrevisao(sinceIso);
    if (!comPrevisao) {
      result.status = "failed";
      result.duration_ms = Date.now() - startedAt;
      tracer.emit("return_drift_backtest_failed", {
        reason: "shop_discovery_failed",
        ...result,
      });
      return result;
    }

    // rotação: primeiro quem está há mais tempo sem retrato (ou nunca teve). Assim o que não coube
    // numa rodada entra na seguinte, em vez de serem sempre os mesmos.
    const { data: retratos } = await lerTudoPorId<{ shop_id: string; computed_at: string }>(() =>
      supabaseAdmin
        .from("sofia_return_drift_snapshots")
        .select("id, shop_id, computed_at")
        .gte("computed_at", sinceIso),
    );
    if (!retratos) {
      result.status = "failed";
      result.duration_ms = Date.now() - startedAt;
      tracer.emit("return_drift_backtest_failed", { reason: "snapshot_read_failed", ...result });
      return result;
    }
    const ultimo = new Map<string, number>();
    for (const r of retratos) {
      ultimo.set(r.shop_id, Math.max(ultimo.get(r.shop_id) ?? 0, Date.parse(r.computed_at)));
    }
    comPrevisao.sort((a, b) => (ultimo.get(a) ?? 0) - (ultimo.get(b) ?? 0));
    const shopIds = comPrevisao.slice(0, MAX_SHOPS_PER_RUN);
    result.shops_deferred = comPrevisao.length - shopIds.length;

    for (const shopId of shopIds) {
      result.shops_processed += 1;
      try {
        const drift = await computeReturnDriftSummary(windowDays, shopId);
        // foto de leitura que falhou mostraria a loja sem nada: conta como falha
        if (drift.incompleto) throw new Error("drift_incompleto");

        const { error: insErr } = await supabaseAdmin.from("sofia_return_drift_snapshots").insert({
          shop_id: shopId,
          window_days: windowDays,
          prediction_count: drift.total_predictions,
          prediction_accuracy: drift.prediction_accuracy,
          average_error_days: drift.average_error_days,
          median_error_days: drift.median_error_days,
          predictions_inside_window: drift.predictions_inside_window,
          predictions_outside_window: drift.predictions_outside_window,
          drift_score: drift.drift_score,
          confidence_accuracy: drift.confidence_accuracy,
          overdue_count: drift.overdue_count,
          by_urgency: drift.by_urgency,
          status: drift.evaluated_predictions > 0 ? "computed" : "partial",
        });

        if (insErr) {
          result.snapshots_failed += 1;
        } else {
          result.snapshots_created += 1;
        }
      } catch {
        result.snapshots_failed += 1;
      }
    }

    if (result.snapshots_failed > 0 && result.snapshots_created === 0) {
      result.status = "failed";
    } else if (result.snapshots_failed > 0) {
      result.status = "partial";
    }

    result.duration_ms = Date.now() - startedAt;
    tracer.emit("return_drift_backtest_finished", { ...result });
    return result;
  } catch {
    result.status = "failed";
    result.duration_ms = Date.now() - startedAt;
    tracer.emit("return_drift_backtest_failed", { reason: "unhandled", ...result });
    return result;
  }
}
