// Sofia Trace Mode — cognitive observability (dev/staging).
// Zero behavior impact. Activated via SOFIA_TRACE_MODE=true.
// Records ONLY technical fields. Never logs PII, prompts, tokens or secrets.
import { logger } from "@/lib/observability.server";
import { lerAmbiente } from "@/lib/config/ambiente.server";

export type SofiaTraceEvent =
  | "message_received"
  | "context_loaded"
  | "tools_available"
  | "tool_selected"
  | "tool_started"
  | "tool_finished"
  | "tool_failed"
  | "decision"
  | "response_sent"
  | "finished"
  | "briefing_started"
  | "briefing_finished"
  | "briefing_disabled"
  | "briefing_built"
  | "briefing_validated"
  | "briefing_invalid"
  | "briefing_prompt_shadow_started"
  | "briefing_prompt_shadow_built"
  | "briefing_prompt_shadow_skipped"
  | "briefing_injection_started"
  | "briefing_injection_applied"
  | "briefing_injection_skipped"
  | "evaluation_started"
  | "evaluation_finished"
  | "intent_classified"
  | "journey_stage_classified"
  | "conversation_state_computed"
  | "conversation_state_hydrated"
  | "decision_hints_generated"
  | "prompt_guidance_generated"
  | "prompt_guidance_applied"
  | "prompt_guidance_skipped"
  | "conversation_quality_started"
  | "conversation_quality_finished"
  | "concierge_health_evaluated"
  | "concierge_readiness_checked"
  | "customer_profile_built"
  | "customer_profile_persisted"
  | "customer_profile_persistence_started"
  | "customer_profile_persistence_finished"
  | "customer_profile_persistence_failed"
  | "opportunity_detected"
  | "opportunity_persistence_started"
  | "opportunity_persistence_finished"
  | "opportunity_persistence_failed"
  | "sales_hint_generated"
  | "sales_hint_applied"
  | "sales_hint_skipped"
  | "sales_hint_persistence_started"
  | "sales_hint_persistence_finished"
  | "sales_hint_persistence_failed"
  | "opportunity_status_updated"
  | "sales_engine_health_checked"
  | "sales_engine_readiness_checked"
  | "relationship_health_computed"
  | "relationship_health_persistence_started"
  | "relationship_health_persistence_finished"
  | "relationship_health_persistence_failed"
  | "relationship_pipeline_started"
  | "relationship_pipeline_finished"
  | "relationship_pipeline_failed"
  | "relationship_hint_generated"
  | "relationship_hint_skipped"
  | "relationship_hint_persistence_started"
  | "relationship_hint_persistence_finished"
  | "relationship_hint_persistence_failed"
  | "return_prediction_generated"
  | "relationship_reactivation_detected"
  | "relationship_reactivation_skipped"
  | "return_prediction_persistence_started"
  | "return_prediction_persistence_finished"
  | "return_prediction_persistence_failed"
  | "return_drift_backtest_started"
  | "return_drift_backtest_finished"
  | "return_drift_backtest_failed"
  | "return_drift_alerts_evaluated"
  | "return_drift_alert_generated"
  | "return_drift_alert_skipped"
  | "relationship_action_policy_evaluated"
  | "relationship_action_recommended"
  | "relationship_action_suppressed"
  | "action_recommendation_persistence_started"
  | "action_recommendation_persistence_finished"
  | "action_recommendation_persistence_failed"
  | "recommendation_review_started"
  | "recommendation_review_finished"
  | "recommendation_review_failed"
  | "manager_snapshot_generated"
  | "manager_health_evaluated"
  | "manager_snapshot_persistence_started"
  | "manager_snapshot_persistence_finished"
  | "manager_snapshot_persistence_failed"
  | "manager_trend_analysis_generated"
  | "manager_status_transition_detected"
  | "manager_alerts_evaluated"
  | "manager_alert_generated"
  | "shop_health_index_generated"
  | "executive_insights_generated"
  | "whatsapp_inbound_received"
  | "whatsapp_inbound_processed"
  | "whatsapp_inbound_failed";

export type SofiaTraceBase = {
  conversation_id?: string | null;
  thread_id?: string | null;
  shop_id?: string | null;
  persona?: string | null;
  context?: string | null;
};

export function isSofiaTraceEnabled(): boolean {
  return lerAmbiente("SOFIA_TRACE_MODE") === "true";
}

export function createSofiaTracer(base: SofiaTraceBase) {
  const enabled = isSofiaTraceEnabled();
  const startedAt = Date.now();
  let step = 0;

  function emit(event: SofiaTraceEvent, fields: Record<string, unknown> = {}) {
    if (!enabled) return;
    step += 1;
    // Fire-and-forget; logger writes JSON to worker logs synchronously but cheaply.
    try {
      logger.info("sofia_trace", event, {
        category: "sofia_trace",
        event,
        step_number: step,
        elapsed_ms: Date.now() - startedAt,
        ...base,
        ...fields,
      });
    } catch {
      // never break the request
    }
  }

  return {
    enabled,
    emit,
    update(patch: Partial<SofiaTraceBase>) {
      Object.assign(base, patch);
    },
  };
}

export type SofiaTracer = ReturnType<typeof createSofiaTracer>;
