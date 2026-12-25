// Sofia Relationship Engine — Pipeline Integration (PR-031).
//
// Best-effort orchestrator: loads minimal context, computes RelationshipHealth
// (PR-029), persists it (PR-030, gated), and generates one advisory hint
// (PR-031, gated). Never blocks the response, never alters Sofia behavior,
// prompts, tools, decisions, or business policies.
//
// SAFETY CONTRACT:
//  - Never throws.
//  - Never sends WhatsApp, never creates campaigns, never executes tools.
//  - Never reads/logs PII (phone, name, email, message, prompt, token, secret).
//  - Gated by SOFIA_RELATIONSHIP_ENGINE_ENABLED (default OFF).

import { lerFusoDaLoja } from "@/lib/loja/fuso-da-loja.server";
import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { buildSofiaCustomerProfile } from "@/lib/sofia/sofia-customer-profile.server";
import type { CustomerHistoryPoint } from "@/lib/sofia/sofia-customer-profile.server";
import { computeRelationshipHealth } from "@/lib/sofia/sofia-relationship-engine.server";
import { computeReturnPrediction } from "@/lib/sofia/sofia-return-predictor.server";
import {
  persistRelationshipHealth,
  isRelationshipPersistenceEnabled,
} from "@/lib/sofia/sofia-relationship-persistence.server";
import {
  buildSofiaRelationshipHints,
  isRelationshipEngineEnabled,
  type RelationshipHintsResult,
} from "@/lib/sofia/sofia-relationship-hints.server";
import {
  isRelationshipHintPersistenceEnabled,
  persistGeneratedRelationshipHint,
  persistSkippedRelationshipHint,
} from "@/lib/sofia/sofia-relationship-hint-persistence.server";
import {
  isReturnPredictionPersistenceEnabled,
  persistReturnPrediction,
} from "@/lib/sofia/sofia-return-prediction-persistence.server";
import { evaluateRelationshipActionPolicy } from "@/lib/sofia/sofia-relationship-action-policy.server";
import {
  isActionRecommendationPersistenceEnabled,
  persistActionRecommendation,
} from "@/lib/sofia/sofia-action-recommendation-persistence.server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: string | null | undefined): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

interface RunRelationshipPipelineInput {
  shopId: string | null;
  customerId: string | null;
  threadId?: string | null;
  context?: {
    intent?: string | null;
    journey_stage?: string | null;
    conversation_state?: string | null;
  };
  tracer: SofiaTracer;
  source?: string;
}

interface RunRelationshipPipelineResult {
  ran: boolean;
  reason?: string;
  hint: RelationshipHintsResult | null;
}

/**
 * Fire-and-forget orchestrator. The returned promise never rejects.
 */
export async function runRelationshipPipeline(
  input: RunRelationshipPipelineInput,
): Promise<RunRelationshipPipelineResult> {
  const tracer = input.tracer;
  const source = input.source ?? "sofia_pipeline";
  const shopId = input.shopId;
  const customerId = input.customerId;
  const threadId = input.threadId ?? null;

  if (!isRelationshipEngineEnabled()) {
    return { ran: false, reason: "flag_off", hint: null };
  }
  if (!isUuid(shopId) || !isUuid(customerId)) {
    return { ran: false, reason: "invalid_scope", hint: null };
  }

  const t0 = Date.now();
  tracer.emit("relationship_pipeline_started", {
    shop_id: shopId,
    thread_id: threadId,
    source,
  });

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: apptRows } = await supabaseAdmin
      .from("appointments")
      .select("starts_at, professional_id, service_id, status, price")
      .eq("shop_id", shopId)
      .eq("client_id", customerId)
      .order("starts_at", { ascending: false })
      .limit(30);

    const history: CustomerHistoryPoint[] = (apptRows ?? []).map((r) => ({
      starts_at: r.starts_at ?? null,
      professional_id: r.professional_id ?? null,
      service_id: r.service_id ?? null,
      service_name: null,
      price: typeof r.price === "number" ? r.price : null,
      status: r.status ?? null,
    }));

    const { data: loyaltyRow } = await supabaseAdmin
      .from("loyalty_accounts")
      .select("points")
      .eq("shop_id", shopId)
      .eq("client_id", customerId)
      .maybeSingle();

    const loyaltyPoints =
      loyaltyRow && typeof (loyaltyRow as { points?: number }).points === "number"
        ? ((loyaltyRow as { points?: number }).points ?? null)
        : null;

    const totalCompleted = history.filter((h) => (h.status ?? "completed") === "completed").length;
    const totalNoShows = history.filter((h) => h.status === "no_show").length;

    // Profile (PR-021) — used only for avg_days / frequency signals.
    const profile = buildSofiaCustomerProfile({
      fuso: await lerFusoDaLoja(supabaseAdmin, shopId),
      history,
      loyalty: { active: (loyaltyPoints ?? 0) > 0, points: loyaltyPoints },
      totalCompleted,
      scope: { shop_id: shopId },
    });

    const health = computeRelationshipHealth({
      profile,
      history,
      loyalty: { active: (loyaltyPoints ?? 0) > 0, points: loyaltyPoints },
      totalCompleted,
      totalNoShows,
      tracer,
      scope: { shop_id: shopId, thread_id: threadId },
    });

    // Return Predictor (PR-033) — pure derivation, advisory only.
    const prediction = computeReturnPrediction({
      profile,
      history,
      health,
      tracer,
      scope: { shop_id: shopId, thread_id: threadId },
    });

    // Return Prediction Persistence (PR-034) — best-effort historical snapshot.
    if (isReturnPredictionPersistenceEnabled()) {
      try {
        await persistReturnPrediction({
          shopId,
          customerId,
          prediction,
          source,
          tracer,
        });
      } catch {
        // never break pipeline
      }
    }

    // Persistence (PR-030) — best-effort, gated by its own flag.
    if (isRelationshipPersistenceEnabled()) {
      try {
        await persistRelationshipHealth({
          shopId,
          customerId,
          health,
          source,
          tracer,
        });
      } catch {
        // never break pipeline
      }
    }

    // Hint generation (PR-031) — advisory only, never injected into prompt.
    const hint = buildSofiaRelationshipHints({
      health,
      context: {
        intent: input.context?.intent ?? null,
        journey_stage: input.context?.journey_stage ?? null,
        conversation_state: input.context?.conversation_state ?? null,
        shop_id: shopId,
        thread_id: threadId,
      },
      tracer,
    });

    // Hint event persistence (PR-032) — best-effort, gated by its own flag.
    if (isRelationshipHintPersistenceEnabled()) {
      try {
        if (hint.hint) {
          await persistGeneratedRelationshipHint({
            shopId,
            customerId,
            threadId,
            hint: hint.hint,
            source,
            tracer,
          });
        } else if (hint.enabled && hint.reason !== "flag_off") {
          await persistSkippedRelationshipHint({
            shopId,
            customerId,
            threadId,
            reason: hint.reason,
            score: health.relationship_score,
            confidence: health.confidence,
            source,
            tracer,
          });
        }
      } catch {
        // never break pipeline
      }
    }

    // Relationship Action Policy (PR-037) + Persistence (PR-038).
    // Advisory only — never executes, never sends messages.
    try {
      const recommendation = evaluateRelationshipActionPolicy(
        {
          relationship: {
            score: health.relationship_score,
            band: health.relationship_band,
            confidence: health.confidence,
            churn_risk: health.churn_risk,
            inactivity_risk: health.inactivity_risk,
            loyalty_strength: health.loyalty_strength,
            engagement_level: health.engagement_level,
          },
          return_prediction: {
            urgency: prediction.urgency,
            overdue: prediction.overdue,
            days_until_return: prediction.days_until_return,
            confidence:
              typeof prediction.prediction_confidence === "number"
                ? prediction.prediction_confidence <= 1
                  ? prediction.prediction_confidence * 100
                  : prediction.prediction_confidence
                : null,
          },
        },
        tracer,
      );

      if (isActionRecommendationPersistenceEnabled() && recommendation.should_recommend) {
        await persistActionRecommendation({
          shopId,
          customerId,
          threadId,
          recommendation,
          source,
          tracer,
        });
      }
    } catch {
      // never break pipeline
    }

    tracer.emit("relationship_pipeline_finished", {
      shop_id: shopId,
      thread_id: threadId,
      source,
      duration_ms: Date.now() - t0,
      score: health.relationship_score,
      band: health.relationship_band,
      hint_generated: hint.hint !== null,
      hint_reason: hint.reason,
    });

    return { ran: true, hint };
  } catch (err) {
    tracer.emit("relationship_pipeline_failed", {
      shop_id: shopId,
      thread_id: threadId,
      source,
      duration_ms: Date.now() - t0,
      reason: err instanceof Error ? err.name : "exception",
    });
    return { ran: false, reason: "exception", hint: null };
  }
}
