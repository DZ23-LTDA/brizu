import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
const telemetry = vi.hoisted(() => ({
  logEvent: vi.fn(),
  logError: vi.fn(),
  metricCounter: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/realtime/observability.server", () => ({
  ...telemetry,
  METRICS: { OUTBOX_PROCESSED: "processed", OUTBOX_RETRY: "retry", OUTBOX_DEAD_LETTER: "dead" },
}));

import {
  getOutboxStats,
  processOutboxBatch,
  registerChannelHandler,
} from "@/lib/realtime/outbox-consumer.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";

type Result = {
  data?: { id: string } | null;
  error?: { message: string } | null;
  count?: number | null;
};
type Write = {
  table: string;
  kind: string;
  value: Record<string, unknown>;
  filters: [string, unknown][];
};
const row = (id = "outbox-a", changes = {}) => ({
  id,
  tenant_id: "tenant-a",
  event_id: `event-${id}`,
  event_type: "APPOINTMENT_CREATED",
  aggregate_id: "appointment-a",
  channel: "realtime",
  payload: {},
  attempt_count: 0,
  max_attempts: 5,
  ...changes,
});
let writes: Write[];
let results: Result[];
const handler = vi.fn<Parameters<typeof registerChannelHandler>[1]>();

beforeEach(() => {
  vi.clearAllMocks();
  writes = [];
  results = [];
  handler.mockReset().mockResolvedValue(undefined);
  registerChannelHandler("realtime", handler);
  db.rpc.mockResolvedValue({ data: [row()], error: null });
  db.from.mockImplementation((table: string) => {
    let write: Write | undefined;
    const result = () => Promise.resolve(results.shift() ?? { data: { id: "saved" }, error: null });
    const builder = {
      update: (value: Record<string, unknown>) => {
        write = { table, kind: "update", value, filters: [] };
        writes.push(write);
        return builder;
      },
      insert: (value: Record<string, unknown>) => {
        write = { table, kind: "insert", value, filters: [] };
        writes.push(write);
        return builder;
      },
      select: () => builder,
      eq: (field: string, value: unknown) => {
        write?.filters.push([field, value]);
        return builder;
      },
      maybeSingle: result,
      single: result,
      then: (resolve: (value: Result) => unknown) => result().then(resolve),
    };
    return builder;
  });
});

describe("outbox persistence acknowledgements", () => {
  it.each([0, 4])(
    "keeps uncertain provider delivery in PROCESSING at attempt %i without retry, delivery or dead-letter metrics",
    async (attempt) => {
      db.rpc.mockResolvedValue({
        data: [row("outbox-a", { attempt_count: attempt })],
        error: null,
      });
      handler.mockRejectedValue(new OutboxDeliveryUncertainError("google_receipt_failed"));
      await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
      expect(handler).toHaveBeenCalledOnce();
      expect(writes).toEqual([]);
      expect(telemetry.metricCounter).not.toHaveBeenCalled();
      expect(telemetry.logError).toHaveBeenCalledWith(
        "outbox_reconciliation_required",
        expect.any(Error),
        expect.objectContaining({ event_id: "event-outbox-a", reason: "google_receipt_failed" }),
      );
    },
  );

  it("propagates a claim failure without invoking a delivery handler", async () => {
    db.rpc.mockResolvedValue({ data: null, error: { message: "unavailable" } });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_claim_persistence_failed");
    expect(handler).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("registers the database error code when the claim fails (diagnosable in the log)", async () => {
    db.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "PGRST202",
        message: "Could not find the function public.claim_outbox_events",
        hint: null,
      },
    });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_claim_persistence_failed");
    expect(telemetry.logError).toHaveBeenCalledWith("outbox_claim_failed", undefined, {
      code: "PGRST202",
      db_message: "Could not find the function public.claim_outbox_events",
      hint: undefined,
    });
  });

  it("transport failure without a code keeps the client message (API down is visible)", async () => {
    db.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "", message: "TypeError: fetch failed", hint: "" },
    });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_claim_persistence_failed");
    expect(telemetry.logError).toHaveBeenCalledWith("outbox_claim_failed", undefined, {
      code: "sem_codigo",
      db_message: "TypeError: fetch failed",
      hint: undefined,
    });
  });

  it("logs only the code when the database message may carry row values", async () => {
    db.rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "23505",
        message: "duplicate key value violates unique constraint; Key (id)=(valor-qualquer)",
        hint: "detalhe com valor",
      },
    });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_claim_persistence_failed");
    expect(telemetry.logError).toHaveBeenCalledWith("outbox_claim_failed", undefined, {
      code: "23505",
      db_message: undefined,
      hint: undefined,
    });
  });

  it("acknowledges delivery only for the claimed tenant and PROCESSING row", async () => {
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(handler).toHaveBeenCalledOnce();
    expect(writes).toEqual([
      expect.objectContaining({
        table: "outbox_events",
        value: expect.objectContaining({ status: "DELIVERED" }),
        filters: [
          ["id", "outbox-a"],
          ["tenant_id", "tenant-a"],
          ["status", "PROCESSING"],
        ],
      }),
    ]);
    expect(telemetry.metricCounter).toHaveBeenCalledWith("processed", 1);
  });

  it.each([
    { data: null, error: { message: "connection lost" } },
    { data: null, error: null },
  ])("does not turn an uncertain delivery acknowledgement into a resend: %j", async (failure) => {
    results.push(failure);
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(handler).toHaveBeenCalledOnce();
    expect(writes.map((item) => item.value.status)).toEqual(["DELIVERED"]);
    expect(telemetry.metricCounter).not.toHaveBeenCalled();
    expect(telemetry.logEvent).not.toHaveBeenCalledWith("outbox_delivered", expect.anything());
    expect(telemetry.logError).toHaveBeenCalledWith(
      "outbox_reconciliation_required",
      expect.any(Error),
      expect.objectContaining({ event_id: "event-outbox-a" }),
    );
  });

  it("finishes the other claimed rows before rejecting a partly persisted batch", async () => {
    db.rpc.mockResolvedValue({ data: [row(), row("outbox-b")], error: null });
    results.push({ data: null, error: { message: "unavailable" } });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(handler).toHaveBeenCalledTimes(2);
    expect(writes.map((item) => item.filters[0][1])).toEqual(["outbox-a", "outbox-b"]);
    expect(telemetry.metricCounter).toHaveBeenCalledTimes(1);
  });

  it("schedules retry with backoff after a handler failure and confirmed write", async () => {
    handler.mockRejectedValue(new Error("provider unavailable"));
    const started = Date.now();
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(writes[0].value).toMatchObject({
      status: "PENDING",
      attempt_count: 1,
      last_error: "provider unavailable",
    });
    expect(Date.parse(String(writes[0].value.next_attempt_at))).toBeGreaterThanOrEqual(
      started + 1000,
    );
    expect(telemetry.metricCounter).toHaveBeenCalledWith("retry", 1);
    expect(telemetry.metricCounter).not.toHaveBeenCalledWith("processed", 1);
  });

  it("does not announce a retry whose write failed", async () => {
    handler.mockRejectedValue(new Error("provider unavailable"));
    results.push({ data: null, error: { message: "database unavailable" } });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(telemetry.metricCounter).not.toHaveBeenCalled();
    expect(telemetry.logEvent).not.toHaveBeenCalledWith(
      "outbox_retry_scheduled",
      expect.anything(),
    );
  });

  it.each(["realtime", "push"])(
    "keeps the claim unresolved when dead-letter insertion fails (%s)",
    async (channel) => {
      db.rpc.mockResolvedValue({
        data: [row("outbox-a", { channel, attempt_count: 4 })],
        error: null,
      });
      handler.mockRejectedValue(new Error("permanent failure"));
      results.push({ data: null, error: { message: "database unavailable" } });
      await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
      expect(writes).toHaveLength(1);
      expect(writes[0].table).toBe("dead_letter_events");
      expect(telemetry.metricCounter).not.toHaveBeenCalled();
    },
  );

  it("requires both dead-letter receipt and terminal state acknowledgement", async () => {
    db.rpc.mockResolvedValue({ data: [row("outbox-a", { attempt_count: 4 })], error: null });
    handler.mockRejectedValue(new Error("permanent failure"));
    results.push(
      { data: { id: "dead-a" }, error: null },
      { data: null, error: { message: "database unavailable" } },
    );
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(writes.map((item) => item.table)).toEqual(["dead_letter_events", "outbox_events"]);
    expect(writes[1].value).toMatchObject({ status: "DEAD_LETTER", attempt_count: 5 });
    expect(telemetry.metricCounter).not.toHaveBeenCalled();
  });

  it("confirms a terminal failure only after saving both records", async () => {
    db.rpc.mockResolvedValue({ data: [row("outbox-a", { attempt_count: 4 })], error: null });
    handler.mockRejectedValue(new Error("permanent failure"));
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(writes.map((item) => item.table)).toEqual(["dead_letter_events", "outbox_events"]);
    expect(telemetry.metricCounter).toHaveBeenCalledWith("dead", 1);
  });
});

describe("outbox health counts", () => {
  it.each([
    { count: null, error: null },
    { count: 0, error: { message: "unavailable" } },
  ])("rejects unavailable statistics instead of reporting zero: %j", async (failure) => {
    results.push({ count: 2 }, failure, { count: 0 }, { count: 1 });
    await expect(getOutboxStats()).rejects.toThrow("outbox_stats_unavailable");
  });

  it("returns confirmed zero and nonzero counts", async () => {
    results.push({ count: 2 }, { count: 0 }, { count: 3 }, { count: 1 });
    await expect(getOutboxStats()).resolves.toEqual({
      pending: 2,
      processing: 0,
      failed: 3,
      dead_letter: 1,
    });
  });
});
