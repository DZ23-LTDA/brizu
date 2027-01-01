/**
 * DZ23 Realtime Orchestration — Unit Tests
 *
 * Tests: event types, observability, correlation context.
 */

import { describe, it, expect } from "vitest";
import {
  EVENT_TYPES,
  OUTBOX_CHANNELS,
  OUTBOX_STATUSES,
  EVENT_SOURCE,
  isDomainEventType,
} from "@/lib/realtime/event-types";
import { Constants } from "@/integrations/supabase/types";
import {
  logEvent,
  logError,
  metricCounter,
  getMetric,
  getMetricsSnapshot,
  METRICS,
} from "@/lib/realtime/observability.server";
import { createRequestContext, propagateHeaders } from "@/lib/realtime/correlation.server";

describe("Domain Event Types", () => {
  it("EVENT_TYPES contains all 17 required event types", () => {
    expect(EVENT_TYPES).toContain("APPOINTMENT_CREATED");
    expect(EVENT_TYPES).toContain("APPOINTMENT_UPDATED");
    expect(EVENT_TYPES).toContain("APPOINTMENT_CANCELLED");
    expect(EVENT_TYPES).toContain("APPOINTMENT_RESCHEDULED");
    expect(EVENT_TYPES).toContain("APPOINTMENT_STATUS_CHANGED");
    expect(EVENT_TYPES).toContain("APPOINTMENT_SERIES_CREATED");
    expect(EVENT_TYPES).toContain("PROFESSIONAL_BLOCK_CREATED");
    expect(EVENT_TYPES).toContain("PROFESSIONAL_BLOCK_REMOVED");
    expect(EVENT_TYPES).toContain("GOOGLE_BUSY_IMPORTED");
    expect(EVENT_TYPES).toContain("GOOGLE_SYNC_REQUESTED");
    expect(EVENT_TYPES).toContain("GOOGLE_SYNC_COMPLETED");
    expect(EVENT_TYPES).toContain("WHATSAPP_BOOKING_REQUESTED");
    expect(EVENT_TYPES).toContain("WHATSAPP_BOOKING_CREATED");
    expect(EVENT_TYPES).toContain("WHATSAPP_REPLY_REQUESTED");
    expect(EVENT_TYPES).toContain("PAYMENT_CONFIRMED");
    expect(EVENT_TYPES).toContain("PAYMENT_FAILED");
    expect(EVENT_TYPES).toContain("CLIENT_UPSERTED");
    expect(EVENT_TYPES.length).toBe(17);
  });

  it("o push da série (R021) passa pelo guard do dead-letter do consumidor", () => {
    expect(Constants.public.Enums.domain_event_type).toContain("APPOINTMENT_SERIES_CREATED");
    expect(isDomainEventType("APPOINTMENT_SERIES_CREATED")).toBe(true);
  });

  it("OUTBOX_CHANNELS contains all 10 channels", () => {
    expect(OUTBOX_CHANNELS).toHaveLength(10);
    expect(OUTBOX_CHANNELS).toContain("atraso");
    expect(OUTBOX_CHANNELS).toContain("hora_nova");
    expect(OUTBOX_CHANNELS).toContain("ausencia");
    expect(OUTBOX_CHANNELS).toContain("lista_espera");
    expect(OUTBOX_CHANNELS).toContain("google_contacts");
    expect(OUTBOX_CHANNELS).toContain("realtime");
    expect(OUTBOX_CHANNELS).toContain("google_sync");
    expect(OUTBOX_CHANNELS).toContain("push");
    expect(OUTBOX_CHANNELS).toContain("whatsapp");
    expect(OUTBOX_CHANNELS).toContain("payment");
  });

  it("OUTBOX_STATUSES contains all 5 statuses", () => {
    expect(OUTBOX_STATUSES).toContain("PENDING");
    expect(OUTBOX_STATUSES).toContain("PROCESSING");
    expect(OUTBOX_STATUSES).toContain("DELIVERED");
    expect(OUTBOX_STATUSES).toContain("FAILED");
    expect(OUTBOX_STATUSES).toContain("DEAD_LETTER");
  });

  it("EVENT_SOURCE contains all channel sources", () => {
    expect(EVENT_SOURCE.WEB).toBe("web");
    expect(EVENT_SOURCE.PWA).toBe("pwa");
    expect(EVENT_SOURCE.ANDROID).toBe("android");
    expect(EVENT_SOURCE.IOS).toBe("ios");
    expect(EVENT_SOURCE.WHATSAPP).toBe("whatsapp");
    expect(EVENT_SOURCE.ADMIN).toBe("admin");
    expect(EVENT_SOURCE.GOOGLE_SYNC).toBe("google_sync");
    expect(EVENT_SOURCE.SYSTEM).toBe("system");
  });
});

describe("Observability", () => {
  it("metricCounter: increments counter correctly", () => {
    metricCounter("test_counter", 1);
    metricCounter("test_counter", 1);
    metricCounter("test_counter", 1);

    expect(getMetric("test_counter")).toBe(3);
  });

  it("getMetricsSnapshot: returns all metrics", () => {
    metricCounter("snapshot_test_1", 5);
    metricCounter("snapshot_test_2", 10);

    const snapshot = getMetricsSnapshot();
    expect(snapshot["snapshot_test_1"]).toBe(5);
    expect(snapshot["snapshot_test_2"]).toBe(10);
  });

  it("METRICS: contains all required metric names", () => {
    expect(METRICS.EVENTS_EMITTED).toBe("events_emitted");
    expect(METRICS.EVENT_EMIT_ERRORS).toBe("event_emit_errors");
    expect(METRICS.OUTBOX_PROCESSED).toBe("outbox_processed");
    expect(METRICS.OUTBOX_FAILED).toBe("outbox_failed");
    expect(METRICS.OUTBOX_DEAD_LETTER).toBe("outbox_dead_letter");
    expect(METRICS.OUTBOX_RETRY).toBe("outbox_retry");
    expect(METRICS.REALTIME_DELIVERY_LATENCY).toBe("realtime_delivery_latency_ms");
    expect(METRICS.GOOGLE_SYNC_FAILURES).toBe("google_sync_failures");
    expect(METRICS.WHATSAPP_BOOKING_CONFLICTS).toBe("whatsapp_booking_conflicts");
    expect(METRICS.IDEMPOTENCY_HITS).toBe("idempotency_hits");
    expect(METRICS.DOUBLE_BOOKING_PREVENTED).toBe("double_booking_prevented");
    expect(METRICS.PUSH_DISPATCHED).toBe("push_dispatched");
    expect(METRICS.PUSH_FAILED).toBe("push_failed");
  });

  it("logEvent: does not throw", () => {
    expect(() => logEvent("test_event", { key: "value" })).not.toThrow();
  });

  it("logError: does not throw with Error object", () => {
    expect(() => logError("test_error", new Error("test"))).not.toThrow();
  });
});

describe("Correlation Context", () => {
  it("createRequestContext: generates unique request IDs and propagates correlation", () => {
    const ctx1 = createRequestContext({ source: "web", tenantId: "shop-1" });
    const ctx2 = createRequestContext({ source: "web", tenantId: "shop-1" });

    // Each call should produce a unique request ID
    expect(ctx1.requestId).not.toBe(ctx2.requestId);
    expect(ctx1.requestId).toBeTruthy();
    expect(ctx2.requestId).toBeTruthy();

    // When no correlation ID is provided, it defaults to the request ID
    expect(ctx1.correlationId).toBe(ctx1.requestId);

    // Tenant and source should be propagated
    expect(ctx1.tenantId).toBe("shop-1");
    expect(ctx1.source).toBe("web");
    expect(ctx1.idempotencyKey).toBeNull();
  });

  it("propagateHeaders: sets x-request-id and x-correlation-id for outgoing requests", () => {
    const ctx = createRequestContext({
      source: "admin",
      tenantId: "shop-2",
      idempotencyKey: "idem-123",
    });

    const outgoing = propagateHeaders(ctx);
    expect(outgoing["x-request-id"]).toBe(ctx.requestId);
    expect(outgoing["x-correlation-id"]).toBe(ctx.correlationId);
  });
});
