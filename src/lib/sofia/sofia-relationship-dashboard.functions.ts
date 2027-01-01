// Sofia Relationship Engine — Dashboard server function (PR-030).
//
// Returns aggregates only. Super_admin gated. No PII, no individual rows.

// painel da plataforma: junta todas as lojas, então o dia é o da plataforma, dito às claras
import { logger } from "@/lib/infra/logger";
import { diaNaLoja, FUSO_PLATAFORMA, hojeNaLoja } from "@/lib/shop-clock";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import { lerTudoPorId } from "@/lib/comum/leitura-paginada";

type RelationshipBandKey = "excellent" | "good" | "regular" | "attention" | "critical";

type RelationshipRiskKey = "low" | "medium" | "high" | "critical";

type RelationshipHintTypeKey =
  | "reengage_client"
  | "thank_loyal_client"
  | "invite_loyalty"
  | "ask_feedback"
  | "suggest_return_visit"
  | "birthday_care"
  | "vip_attention"
  | "human_follow_up"
  | "unknown";

type RelationshipHintPriorityKey = "low" | "medium" | "high" | "critical";

type RelationshipHintMomentKey = "now" | "after_booking" | "post_service" | "later" | "never";

interface RelationshipHintDaily {
  date: string; // YYYY-MM-DD
  generated: number;
  skipped: number;
}

interface SofiaRelationshipHintFunnel {
  total: number;
  generated: number;
  skipped: number;
  generated_rate: number; // 0..100
  skipped_rate: number; // 0..100
  by_hint_type: Record<RelationshipHintTypeKey, number>;
  by_priority: Record<RelationshipHintPriorityKey, number>;
  by_moment: Record<RelationshipHintMomentKey, number>;
  by_skip_reason: Record<string, number>;
  daily: RelationshipHintDaily[];
  window_days: number;
  last_event_at: string | null;
}

export type ReactivationUrgencyKey = "none" | "low" | "medium" | "high" | "critical";

export interface ReactivationByHintType {
  hint_type: string;
  generated: number;
  reactivated: number;
  reactivation_rate: number;
  avg_days_to_return: number | null;
}

interface SofiaRelationshipPredictorSummary {
  window_days: number;
  hints_generated: number;
  reactivations_detected: number;
  reactivations_skipped: number;
  reactivation_rate: number;
  avg_days_to_return: number | null;
  median_days_to_return: number | null;
  in_prediction_window: number;
  prediction_window_accuracy: number;
  by_hint_type: ReactivationByHintType[];
  by_urgency: Record<ReactivationUrgencyKey, number>;
  last_reactivation_at: string | null;
  /** Number of relationship_health rows with high/critical inactivity_risk. */
  overdue_clients: number;
}

interface SofiaReturnDriftSummary {
  window_days: number;
  total_predictions: number;
  evaluated_predictions: number;
  prediction_accuracy: number;
  average_error_days: number | null;
  median_error_days: number | null;
  predictions_inside_window: number;
  predictions_outside_window: number;
  drift_score: number;
  confidence_accuracy: number;
  by_urgency: Record<ReactivationUrgencyKey, number>;
  overdue_count: number;
  last_prediction_at: string | null;
  /** PR-035 — recent backtest snapshot trend (most recent first). */
  recent_snapshots: DriftSnapshotPoint[];
  last_snapshot_at: string | null;
  last_backtest_status: "computed" | "partial" | "failed" | null;
  shops_in_degradation: number;
  accuracy_trend: "up" | "down" | "flat" | "unknown";
  drift_trend: "up" | "down" | "flat" | "unknown";
}

interface DriftSnapshotPoint {
  computed_at: string;
  drift_score: number | null;
  prediction_accuracy: number | null;
  prediction_count: number;
}

interface SofiaReturnDriftAlertsSummary {
  last_evaluated_at: string | null;
  worst_severity: "info" | "warning" | "critical" | "none";
  alerts_generated: number;
  shops_evaluated: number;
  stale_backtests: number;
  shops_in_degradation: number;
  accuracy_drops: number;
  overdue_spikes: number;
  by_type: Record<string, number>;
  by_severity: Record<string, number>;
}

export interface SofiaRelationshipDashboard {
  total: number;
  avg_score: number;
  avg_confidence: number; // 0..100
  last_sync_at: string | null;
  bands: Record<RelationshipBandKey, number>;
  churn_risk: Record<RelationshipRiskKey, number>;
  inactivity_risk: Record<RelationshipRiskKey, number>;
  recovery_priority: Record<RelationshipRiskKey, number>;
  loyalty: Record<"none" | "weak" | "moderate" | "strong", number>;
  engagement: Record<"low" | "medium" | "high", number>;
  recurrence: Record<"sporadic" | "occasional" | "regular" | "frequent", number>;
  hints: SofiaRelationshipHintFunnel;
  predictor: SofiaRelationshipPredictorSummary;
  drift: SofiaReturnDriftSummary;
  alerts: SofiaReturnDriftAlertsSummary;
  action_policy: SofiaRelationshipActionPolicySummary;
  review: SofiaRecommendationReviewSummary;
}

interface SofiaRecommendationReviewDaily {
  date: string; // YYYY-MM-DD
  reviewed: number;
}

interface SofiaRecommendationReviewSummary {
  pending: number;
  completed: number;
  dismissed: number;
  expired: number;
  total_reviewed: number;
  reviewed_today: number;
  review_rate: number; // 0..100 (reviewed / generated)
  avg_review_duration_ms: number;
  by_reason_code: Record<string, number>;
  review_distribution: Record<"completed" | "dismissed" | "expired", number>;
  daily: SofiaRecommendationReviewDaily[];
  window_days: number;
  last_reviewed_at: string | null;
}

interface SofiaActionRecommendationDaily {
  date: string; // YYYY-MM-DD
  recommended: number;
}

interface SofiaRelationshipActionPolicySummary {
  /** PR-038 — flips true when SOFIA_RELATIONSHIP_ACTION_PERSISTENCE_ENABLED. */
  persistence_enabled: boolean;
  recommendations_generated: number;
  recommendations_suppressed: number;
  requires_human: number;
  requires_human_rate: number; // 0..100
  avg_confidence: number; // 0..100
  by_action_type: Record<string, number>;
  by_priority: Record<string, number>;
  by_status: Record<string, number>;
  daily: SofiaActionRecommendationDaily[];
  window_days: number;
  last_evaluated_at: string | null;
}

const EMPTY_BANDS: Record<RelationshipBandKey, number> = {
  excellent: 0,
  good: 0,
  regular: 0,
  attention: 0,
  critical: 0,
};
const EMPTY_RISKS: Record<RelationshipRiskKey, number> = {
  low: 0,
  medium: 0,
  high: 0,
  critical: 0,
};

const EMPTY_HINT_TYPES: Record<RelationshipHintTypeKey, number> = {
  reengage_client: 0,
  thank_loyal_client: 0,
  invite_loyalty: 0,
  ask_feedback: 0,
  suggest_return_visit: 0,
  birthday_care: 0,
  vip_attention: 0,
  human_follow_up: 0,
  unknown: 0,
};
const EMPTY_HINT_PRIORITIES: Record<RelationshipHintPriorityKey, number> = {
  low: 0,
  medium: 0,
  high: 0,
  critical: 0,
};
const EMPTY_HINT_MOMENTS: Record<RelationshipHintMomentKey, number> = {
  now: 0,
  after_booking: 0,
  post_service: 0,
  later: 0,
  never: 0,
};

const HINTS_WINDOW_DAYS = 30;

function emptyHints(): SofiaRelationshipHintFunnel {
  return {
    total: 0,
    generated: 0,
    skipped: 0,
    generated_rate: 0,
    skipped_rate: 0,
    by_hint_type: { ...EMPTY_HINT_TYPES },
    by_priority: { ...EMPTY_HINT_PRIORITIES },
    by_moment: { ...EMPTY_HINT_MOMENTS },
    by_skip_reason: {},
    daily: [],
    window_days: HINTS_WINDOW_DAYS,
    last_event_at: null,
  };
}

function emptyDashboard(): SofiaRelationshipDashboard {
  return {
    total: 0,
    avg_score: 0,
    avg_confidence: 0,
    last_sync_at: null,
    bands: { ...EMPTY_BANDS },
    churn_risk: { ...EMPTY_RISKS },
    inactivity_risk: { ...EMPTY_RISKS },
    recovery_priority: { ...EMPTY_RISKS },
    loyalty: { none: 0, weak: 0, moderate: 0, strong: 0 },
    engagement: { low: 0, medium: 0, high: 0 },
    recurrence: { sporadic: 0, occasional: 0, regular: 0, frequent: 0 },
    hints: emptyHints(),
    predictor: emptyPredictor(),
    drift: emptyDrift(),
    alerts: emptyAlerts(),
    action_policy: emptyActionPolicy(),
    review: emptyReview(),
  };
}

function emptyReview(): SofiaRecommendationReviewSummary {
  return {
    pending: 0,
    completed: 0,
    dismissed: 0,
    expired: 0,
    total_reviewed: 0,
    reviewed_today: 0,
    review_rate: 0,
    avg_review_duration_ms: 0,
    by_reason_code: {},
    review_distribution: { completed: 0, dismissed: 0, expired: 0 },
    daily: [],
    window_days: 30,
    last_reviewed_at: null,
  };
}

function emptyActionPolicy(): SofiaRelationshipActionPolicySummary {
  return {
    persistence_enabled: lerAmbiente("SOFIA_RELATIONSHIP_ACTION_PERSISTENCE_ENABLED") === "true",
    recommendations_generated: 0,
    recommendations_suppressed: 0,
    requires_human: 0,
    requires_human_rate: 0,
    avg_confidence: 0,
    by_action_type: {},
    by_priority: {},
    by_status: {},
    daily: [],
    window_days: 30,
    last_evaluated_at: null,
  };
}

function emptyAlerts(): SofiaReturnDriftAlertsSummary {
  return {
    last_evaluated_at: null,
    worst_severity: "none",
    alerts_generated: 0,
    shops_evaluated: 0,
    stale_backtests: 0,
    shops_in_degradation: 0,
    accuracy_drops: 0,
    overdue_spikes: 0,
    by_type: {},
    by_severity: {},
  };
}

function emptyDrift(): SofiaReturnDriftSummary {
  return {
    window_days: 90,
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
    recent_snapshots: [],
    last_snapshot_at: null,
    last_backtest_status: null,
    shops_in_degradation: 0,
    accuracy_trend: "unknown",
    drift_trend: "unknown",
  };
}

function emptyPredictor(): SofiaRelationshipPredictorSummary {
  return {
    window_days: 30,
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
    overdue_clients: 0,
  };
}

interface DbRow {
  relationship_score: number | null;
  relationship_band: string | null;
  loyalty_strength: string | null;
  engagement_level: string | null;
  recurrence_level: string | null;
  inactivity_risk: string | null;
  churn_risk: string | null;
  recovery_priority: string | null;
  confidence: number | null;
  updated_at: string | null;
}

interface HintRow {
  event_name: string | null;
  hint_type: string | null;
  priority: string | null;
  suggested_moment: string | null;
  reason_code: string | null;
  created_at: string | null;
}

function bump<K extends string>(rec: Record<K, number>, key: string | null): void {
  if (!key) return;
  if (Object.prototype.hasOwnProperty.call(rec, key)) {
    (rec as Record<string, number>)[key] += 1;
  }
}

async function loadHintFunnel(): Promise<SofiaRelationshipHintFunnel> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const since = new Date(Date.now() - HINTS_WINDOW_DAYS * 24 * 60 * 60_000).toISOString();
  const { data, error } = await lerTudoPorId(() =>
    supabaseAdmin
      .from("sofia_relationship_hint_events")
      .select("id, event_name, hint_type, priority, suggested_moment, reason_code, created_at")
      .gte("created_at", since),
  );

  if (error || !data || data.length === 0) return emptyHints();

  const out = emptyHints();
  const dailyMap = new Map<string, RelationshipHintDaily>();
  let lastEventAt: number | null = null;

  for (const row of data as HintRow[]) {
    out.total += 1;
    const event = row.event_name;
    if (event === "relationship_hint_generated") {
      out.generated += 1;
      bump(out.by_hint_type, row.hint_type);
      bump(out.by_priority, row.priority);
      bump(out.by_moment, row.suggested_moment);
    } else if (event === "relationship_hint_skipped") {
      out.skipped += 1;
      const reason = row.reason_code ?? "unknown";
      out.by_skip_reason[reason] = (out.by_skip_reason[reason] ?? 0) + 1;
    }

    if (row.created_at) {
      const ts = Date.parse(row.created_at);
      if (Number.isFinite(ts)) {
        if (lastEventAt === null || ts > lastEventAt) lastEventAt = ts;
        const day = diaNaLoja(ts, FUSO_PLATAFORMA);
        const entry = dailyMap.get(day) ?? { date: day, generated: 0, skipped: 0 };
        if (event === "relationship_hint_generated") entry.generated += 1;
        else if (event === "relationship_hint_skipped") entry.skipped += 1;
        dailyMap.set(day, entry);
      }
    }
  }

  out.generated_rate = out.total > 0 ? Math.round((out.generated / out.total) * 1000) / 10 : 0;
  out.skipped_rate = out.total > 0 ? Math.round((out.skipped / out.total) * 1000) / 10 : 0;
  out.daily = Array.from(dailyMap.values()).sort((a, b) => (a.date < b.date ? -1 : 1));
  out.last_event_at = lastEventAt ? new Date(lastEventAt).toISOString() : null;

  return out;
}

export const getSofiaRelationshipDashboard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<SofiaRelationshipDashboard> => {
    const isAdmin = await isSuperAdmin(context);
    if (!isAdmin) throw new Error("Forbidden");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await lerTudoPorId(() =>
      supabaseAdmin
        .from("sofia_relationship_health")
        .select(
          "id, relationship_score, relationship_band, loyalty_strength, engagement_level, recurrence_level, inactivity_risk, churn_risk, recovery_priority, confidence, updated_at",
        ),
    );

    const out = emptyDashboard();
    out.hints = await loadHintFunnel();

    // PR-034 — historical prediction drift aggregates (best-effort).
    try {
      const { computeReturnDriftSummary } = await import("@/lib/sofia/sofia-return-drift.server");
      const driftCore = await computeReturnDriftSummary(90);
      out.drift = { ...out.drift, ...driftCore };
    } catch {
      // keep emptyDrift on failure
    }

    // PR-035 — backtest snapshot trend (best-effort).
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      // os 30 dias inteiros: um teto de linhas deixava de fora as lojas além dele
      const desdeRetratos = new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString();
      const { data: snaps, error: erroDosRetratos } = await lerTudoPorId<{
        shop_id: string;
        computed_at: string;
        drift_score: number | null;
        prediction_accuracy: number | null;
        prediction_count: number | null;
        status: "computed" | "partial" | "failed" | null;
      }>(() =>
        supabaseAdmin
          .from("sofia_return_drift_snapshots")
          .select(
            "id, shop_id, computed_at, drift_score, prediction_accuracy, prediction_count, status",
          )
          .gte("computed_at", desdeRetratos),
      );
      if (erroDosRetratos) {
        logger.error("[sofia-painel] falha ao ler os retratos de 30 dias", erroDosRetratos);
      }
      const rows = (snaps ?? []).sort(
        (a, b) => Date.parse(b.computed_at) - Date.parse(a.computed_at),
      );
      if (!erroDosRetratos && rows.length === 0) {
        // nada nos 30 dias: a tela ainda diz quando foi o último cálculo
        const { data: ultimo } = await supabaseAdmin
          .from("sofia_return_drift_snapshots")
          .select("computed_at, status")
          .order("computed_at", { ascending: false })
          .limit(1);
        const antigo = ultimo?.[0] as
          | { computed_at: string; status: "computed" | "partial" | "failed" | null }
          | undefined;
        out.drift.last_snapshot_at = antigo?.computed_at ?? null;
        out.drift.last_backtest_status = antigo?.status ?? null;
      }
      if (rows.length > 0) {
        out.drift.last_snapshot_at = rows[0].computed_at;
        out.drift.last_backtest_status = rows[0].status ?? null;

        // Latest snapshot per shop
        const latestPerShop = new Map<string, (typeof rows)[number]>();
        for (const r of rows) if (!latestPerShop.has(r.shop_id)) latestPerShop.set(r.shop_id, r);
        let degradation = 0;
        for (const r of latestPerShop.values()) {
          if ((r.drift_score ?? 0) >= 50) degradation += 1;
        }
        out.drift.shops_in_degradation = degradation;

        // Aggregate timeline (most recent 12 points, newest first)
        const timeline = rows.slice(0, 12).map((r) => ({
          computed_at: r.computed_at,
          drift_score: r.drift_score,
          prediction_accuracy: r.prediction_accuracy,
          prediction_count: r.prediction_count ?? 0,
        }));
        out.drift.recent_snapshots = timeline;

        if (timeline.length >= 2) {
          const newest = timeline[0];
          const oldest = timeline[timeline.length - 1];
          const dA = (newest.prediction_accuracy ?? 0) - (oldest.prediction_accuracy ?? 0);
          const dD = (newest.drift_score ?? 0) - (oldest.drift_score ?? 0);
          out.drift.accuracy_trend = Math.abs(dA) < 1 ? "flat" : dA > 0 ? "up" : "down";
          out.drift.drift_trend = Math.abs(dD) < 1 ? "flat" : dD > 0 ? "up" : "down";
        }
      }
    } catch {
      // keep defaults on failure
    }

    // PR-036 — latest return-drift alert evaluation (best-effort).
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: notif } = await supabaseAdmin
        .from("platform_notifications")
        .select("created_at, severity, metadata")
        .eq("kind", "sofia_return_drift_alert")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (notif) {
        const meta = (notif.metadata ?? {}) as Record<string, unknown>;
        const num = (k: string): number => {
          const v = meta[k];
          return typeof v === "number" && Number.isFinite(v) ? v : 0;
        };
        const sev = (meta["worst_severity"] ?? notif.severity ?? "none") as
          | "info"
          | "warning"
          | "critical"
          | "none";
        out.alerts = {
          last_evaluated_at: notif.created_at,
          worst_severity: sev,
          alerts_generated: num("alerts_generated"),
          shops_evaluated: num("shops_evaluated"),
          stale_backtests: num("stale_backtests"),
          shops_in_degradation: num("shops_in_degradation"),
          accuracy_drops: num("accuracy_drops"),
          overdue_spikes: num("overdue_spikes"),
          by_type: (meta["by_type"] as Record<string, number>) ?? {},
          by_severity: (meta["by_severity"] as Record<string, number>) ?? {},
        };
      }
    } catch {
      // keep emptyAlerts on failure
    }

    // PR-033 — closed-loop reactivation aggregates (best-effort).
    try {
      const { computeReactivationSummary } = await import("@/lib/sofia/sofia-reactivation.server");
      const reactivation = await computeReactivationSummary();
      out.predictor = {
        ...out.predictor,
        ...reactivation,
      };
    } catch {
      // keep emptyPredictor on failure
    }

    // PR-038 — action recommendation aggregates (best-effort).
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const windowDays = 30;
      const since = new Date(Date.now() - windowDays * 24 * 60 * 60_000).toISOString();
      const { data: recs } = await lerTudoPorId(() =>
        supabaseAdmin
          .from("sofia_action_recommendations")
          .select("id, action_type, priority, status, confidence, requires_human, created_at")
          .gte("created_at", since),
      );

      const rows = (recs ?? []) as Array<{
        action_type: string | null;
        priority: string | null;
        status: string | null;
        confidence: number | null;
        requires_human: boolean | null;
        created_at: string | null;
      }>;

      const ap = out.action_policy;
      ap.window_days = windowDays;

      if (rows.length > 0) {
        let sumConfA = 0;
        let confCountA = 0;
        let humans = 0;
        let lastAt: number | null = null;
        const daily = new Map<string, SofiaActionRecommendationDaily>();

        for (const r of rows) {
          ap.recommendations_generated += 1;
          if (r.action_type) {
            ap.by_action_type[r.action_type] = (ap.by_action_type[r.action_type] ?? 0) + 1;
          }
          if (r.priority) {
            ap.by_priority[r.priority] = (ap.by_priority[r.priority] ?? 0) + 1;
          }
          if (r.status) {
            ap.by_status[r.status] = (ap.by_status[r.status] ?? 0) + 1;
          }
          if (typeof r.confidence === "number" && Number.isFinite(r.confidence)) {
            sumConfA += r.confidence;
            confCountA += 1;
          }
          if (r.requires_human) humans += 1;
          if (r.created_at) {
            const ts = Date.parse(r.created_at);
            if (Number.isFinite(ts)) {
              if (lastAt === null || ts > lastAt) lastAt = ts;
              const day = diaNaLoja(ts, FUSO_PLATAFORMA);
              const entry = daily.get(day) ?? { date: day, recommended: 0 };
              entry.recommended += 1;
              daily.set(day, entry);
            }
          }
        }

        ap.requires_human = humans;
        ap.requires_human_rate =
          ap.recommendations_generated > 0
            ? Math.round((humans / ap.recommendations_generated) * 1000) / 10
            : 0;
        ap.avg_confidence = confCountA > 0 ? Math.round((sumConfA / confCountA) * 10) / 10 : 0;
        ap.daily = Array.from(daily.values()).sort((a, b) => (a.date < b.date ? -1 : 1));
        ap.last_evaluated_at = lastAt ? new Date(lastAt).toISOString() : null;
      }
    } catch {
      // keep emptyActionPolicy on failure
    }

    // PR-039 — recommendation review aggregates (best-effort, non-PII only).
    try {
      const windowDays = 30;
      const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();
      const todayKey = hojeNaLoja(new Date(), FUSO_PLATAFORMA);

      const [{ data: logs }, { count: pendentes }] = await Promise.all([
        lerTudoPorId(() =>
          supabaseAdmin
            .from("sofia_action_review_log")
            .select(
              "id, new_status, previous_status, reason_code, reviewed_at, duration_since_recommended_ms",
            )
            .gte("reviewed_at", since),
        ),
        supabaseAdmin
          .from("sofia_action_recommendations")
          .select("id", { count: "exact", head: true })
          .eq("status", "recommended"),
      ]);

      const rv = out.review;
      rv.window_days = windowDays;
      rv.pending = pendentes ?? 0;

      const logRows = (logs ?? []) as Array<{
        new_status: string | null;
        previous_status: string | null;
        reason_code: string | null;
        reviewed_at: string | null;
        duration_since_recommended_ms: number | null;
      }>;

      if (logRows.length > 0) {
        let sumDuration = 0;
        let durCount = 0;
        let lastAt: number | null = null;
        const dailyMap = new Map<string, SofiaRecommendationReviewDaily>();

        for (const r of logRows) {
          rv.total_reviewed += 1;
          if (r.new_status === "completed") {
            rv.completed += 1;
            rv.review_distribution.completed += 1;
          } else if (r.new_status === "dismissed") {
            rv.dismissed += 1;
            rv.review_distribution.dismissed += 1;
          } else if (r.new_status === "expired") {
            rv.expired += 1;
            rv.review_distribution.expired += 1;
          }
          if (r.reason_code) {
            rv.by_reason_code[r.reason_code] = (rv.by_reason_code[r.reason_code] ?? 0) + 1;
          }
          if (
            typeof r.duration_since_recommended_ms === "number" &&
            Number.isFinite(r.duration_since_recommended_ms)
          ) {
            sumDuration += r.duration_since_recommended_ms;
            durCount += 1;
          }
          if (r.reviewed_at) {
            const ts = Date.parse(r.reviewed_at);
            if (Number.isFinite(ts)) {
              if (lastAt === null || ts > lastAt) lastAt = ts;
              const day = diaNaLoja(ts, FUSO_PLATAFORMA);
              if (day === todayKey) rv.reviewed_today += 1;
              const entry = dailyMap.get(day) ?? { date: day, reviewed: 0 };
              entry.reviewed += 1;
              dailyMap.set(day, entry);
            }
          }
        }

        rv.avg_review_duration_ms = durCount > 0 ? Math.round(sumDuration / durCount) : 0;
        rv.daily = Array.from(dailyMap.values()).sort((a, b) => (a.date < b.date ? -1 : 1));
        rv.last_reviewed_at = lastAt ? new Date(lastAt).toISOString() : null;
      }

      const denom = out.action_policy.recommendations_generated || 0;
      rv.review_rate = denom > 0 ? Math.round((rv.total_reviewed / denom) * 1000) / 10 : 0;
    } catch {
      // keep emptyReview on failure
    }

    if (error || !data || data.length === 0) {
      return out;
    }

    let sumScore = 0;
    let sumConf = 0;
    let confCount = 0;
    let lastSync: number | null = null;

    for (const row of data as DbRow[]) {
      out.total += 1;
      const score = Number(row.relationship_score ?? 0);
      if (Number.isFinite(score)) sumScore += score;
      if (row.confidence !== null && Number.isFinite(Number(row.confidence))) {
        sumConf += Number(row.confidence);
        confCount += 1;
      }
      bump(out.bands, row.relationship_band);
      bump(out.churn_risk, row.churn_risk);
      bump(out.inactivity_risk, row.inactivity_risk);
      bump(out.recovery_priority, row.recovery_priority);
      bump(out.loyalty, row.loyalty_strength);
      bump(out.engagement, row.engagement_level);
      bump(out.recurrence, row.recurrence_level);

      if (row.updated_at) {
        const t = Date.parse(row.updated_at);
        if (Number.isFinite(t) && (lastSync === null || t > lastSync)) lastSync = t;
      }
    }

    out.avg_score = out.total > 0 ? Math.round((sumScore / out.total) * 10) / 10 : 0;
    out.avg_confidence = confCount > 0 ? Math.round((sumConf / confCount) * 10) / 10 : 0;
    out.last_sync_at = lastSync ? new Date(lastSync).toISOString() : null;
    out.predictor.overdue_clients =
      (out.inactivity_risk.high ?? 0) + (out.inactivity_risk.critical ?? 0);

    return out;
  });
