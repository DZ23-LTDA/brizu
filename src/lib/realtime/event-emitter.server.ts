/**
 * DZ23 Realtime Orchestration — Event Emitter
 *
 * Emits domain events + outbox entries atomically via Supabase RPC.
 * Never publishes to external services directly — outbox consumer does that.
 */

import { jsonOu } from "@/integrations/supabase/types-helpers";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";
import type { DomainEventType, DomainEventPayload } from "./event-types";
import { getRequestContext, type RequestContext } from "./correlation.server";
import { logEvent, metricCounter } from "./observability.server";

export interface EmitEventOptions {
  tenantId: string;
  aggregateType: string;
  aggregateId: string;
  eventType: DomainEventType;
  source?: string;
  payload?: DomainEventPayload;
  ctx?: RequestContext;
  channels?: string[];
}

/**
 * Emit a domain event + outbox entries in a single transaction.
 * Uses the emit_domain_event RPC function (created in migration quest228).
 *
 * The RPC atomically:
 * 1. Inserts into domain_events
 * 2. Inserts into outbox_events (PENDING)
 *
 * The outbox consumer will later deliver to external services.
 */
export async function emitEvent(opts: EmitEventOptions): Promise<string | null> {
  const ctx = opts.ctx ?? getRequestContext();

  try {
    const { data, error } = await supabaseAdmin.rpc("emit_domain_event", {
      p_tenant_id: opts.tenantId,
      p_aggregate_type: opts.aggregateType,
      p_aggregate_id: opts.aggregateId,
      p_event_type: opts.eventType,
      p_source: opts.source ?? ctx.source,
      p_correlation_id: ctx.correlationId,
      p_request_id: ctx.requestId,
      p_idempotency_key: ctx.idempotencyKey ?? undefined,
      p_payload: (opts.payload ?? {}) as Json,
    });

    if (error) {
      logEvent("event_emit_error", {
        event_type: opts.eventType,
        aggregate_id: opts.aggregateId,
        error: error.message,
        request_id: ctx.requestId,
        correlation_id: ctx.correlationId,
      });
      metricCounter("event_emit_errors", 1);
      return null;
    }

    const eventId = data as string | null;

    // If additional channels were requested, create outbox entries
    if (eventId && opts.channels && opts.channels.length > 0) {
      for (const channel of opts.channels) {
        await supabaseAdmin.from("outbox_events").insert({
          tenant_id: opts.tenantId,
          event_id: eventId,
          event_type: opts.eventType,
          aggregate_id: opts.aggregateId,
          channel,
          status: "PENDING",
          payload: jsonOu(opts.payload as Json | undefined, {}),
        });
      }
    }

    logEvent("event_emitted", {
      event_id: eventId,
      event_type: opts.eventType,
      aggregate_id: opts.aggregateId,
      source: opts.source ?? ctx.source,
      request_id: ctx.requestId,
    });
    metricCounter("events_emitted", 1);

    return eventId;
  } catch (err) {
    logEvent("event_emit_exception", {
      event_type: opts.eventType,
      error: err instanceof Error ? err.message : String(err),
      request_id: ctx.requestId,
    });
    return null;
  }
}

/**
 * Batch emit multiple events in a single call.
 */
export async function emitEvents(events: EmitEventOptions[]): Promise<(string | null)[]> {
  return Promise.all(events.map((e) => emitEvent(e)));
}
