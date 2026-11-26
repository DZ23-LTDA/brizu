import { beforeEach, describe, expect, it, vi } from "vitest";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";

type Event = {
  id: string;
  tenant_id: string;
  event_id: string;
  event_type: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
};
const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: Event) => Promise<void>>(),
  from: vi.fn(),
  send: vi.fn(),
  removeChannel: vi.fn(),
  channel: vi.fn(),
  sendText: vi.fn(),
  push: vi.fn(),
  upsert: vi.fn(),
  remove: vi.fn(),
  metric: vi.fn(),
  log: vi.fn(),
}));
vi.mock("@/lib/realtime/outbox-consumer.server", () => ({
  registerChannelHandler: (key: string, handler: (event: Event) => Promise<void>) =>
    state.handlers.set(key, handler),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: state.from, channel: state.channel, removeChannel: state.removeChannel },
}));
vi.mock("@/lib/realtime/observability.server", () => ({
  logEvent: state.log,
  logError: vi.fn(),
  metricCounter: state.metric,
  METRICS: {
    GOOGLE_SYNC_SUCCESSES: "g-success",
    GOOGLE_SYNC_FAILURES: "g-failure",
    PUSH_DISPATCHED: "push",
    PUSH_FAILED: "push-failed",
  },
}));
vi.mock("@/lib/whatsapp-hub.server", () => ({ sendText: state.sendText }));
vi.mock("@/lib/push.server", () => ({ sendPushToUser: state.push, isPushConfigured: () => true }));
vi.mock("@/lib/google-calendar.server", () => ({
  upsertEventForAppointment: state.upsert,
  deleteEventForAppointment: state.remove,
}));
import "@/lib/realtime/channel-handlers.server";

type Result = { data: Record<string, unknown> | null; error: { message: string } | null };
let results: Result[];
let filters: [string, unknown][];
const event: Event = {
  id: "outbox-a",
  tenant_id: "shop-a",
  event_id: "event-a",
  event_type: "APPOINTMENT_CANCELLED",
  aggregate_id: "appointment-a",
  payload: { appointment_id: "appointment-a", shop_id: "shop-a", client_id: "client-a" },
};
const deliver = (channel: string, value = event) => state.handlers.get(channel)!(value);
beforeEach(() => {
  vi.clearAllMocks();
  results = [];
  filters = [];
  state.send.mockResolvedValue("ok");
  state.channel.mockReturnValue({ send: state.send });
  state.removeChannel.mockResolvedValue("ok");
  state.sendText.mockResolvedValue({ status: "sent", id: "provider-id" });
  state.upsert.mockResolvedValue({ ok: true, eventId: "google-id" });
  state.remove.mockResolvedValue({ ok: true });
  state.from.mockImplementation(() => {
    const builder = {
      select: () => builder,
      update: () => builder,
      eq: (key: string, value: unknown) => {
        filters.push([key, value]);
        return builder;
      },
      maybeSingle: () => Promise.resolve(results.shift() ?? { data: { id: "saved" }, error: null }),
    };
    return builder;
  });
});

describe("outbox channel delivery acknowledgements", () => {
  it("push do trigger (só o id do agendamento): acha os destinatários pelo agendamento", async () => {
    // 1) o agendamento (mesma loja) 2) o cliente 3) o profissional
    results.push({ data: { client_id: "client-a", professional_id: "pro-a" }, error: null });
    results.push({ data: { user_id: "user-a", auth_user_id: null }, error: null });
    results.push({ data: { user_id: "user-b" }, error: null });
    state.push.mockResolvedValue({ configured: true, subscriptions: 1, sent: 1, failed: 0 });
    await deliver("push", {
      ...event,
      event_type: "APPOINTMENT_CREATED",
      payload: { appointment_id: "appointment-a" },
    });
    expect(state.push).toHaveBeenCalledTimes(2);
    expect(filters).toContainEqual(["shop_id", "shop-a"]);
  });

  it("does not retry all recipients after partial push delivery", async () => {
    results.push({ data: { user_id: "user-a" }, error: null });
    state.push.mockResolvedValue({ configured: true, subscriptions: 2, sent: 1, failed: 1 });
    await expect(deliver("push")).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(state.metric).not.toHaveBeenCalled();
  });
  it("keeps push uncertain if the second recipient fails after the first received it", async () => {
    results.push({ data: { user_id: "user-a", auth_user_id: "user-b" }, error: null });
    state.push
      .mockResolvedValueOnce({ configured: true, subscriptions: 1, sent: 1, failed: 0 })
      .mockRejectedValueOnce(new Error("push_subscriptions_read_failed"));
    await expect(deliver("push")).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(state.push).toHaveBeenCalledTimes(2);
    expect(state.metric).not.toHaveBeenCalled();
  });
  it.each(["error", "timed out"])(
    "rejects realtime %s without reporting delivery and cleans the channel",
    async (result) => {
      state.send.mockResolvedValue(result);
      await expect(deliver("realtime")).rejects.toThrow("realtime_delivery_failed");
      expect(state.log).not.toHaveBeenCalledWith("realtime_dispatched", expect.anything());
      expect(state.removeChannel).toHaveBeenCalledOnce();
    },
  );
  it("does not convert cleanup failure after realtime success into a resend", async () => {
    state.removeChannel.mockRejectedValue(new Error("cleanup"));
    await expect(deliver("realtime")).resolves.toBeUndefined();
    expect(state.log).toHaveBeenCalledWith("realtime_dispatched", expect.anything());
  });
  it("propagates WhatsApp client read failure before sending", async () => {
    results.push({ data: null, error: { message: "database unavailable" } });
    await expect(deliver("whatsapp")).rejects.toThrow("whatsapp_client_read_failed");
    expect(state.sendText).not.toHaveBeenCalled();
  });
  it("requires a sent receipt and disables nested WhatsApp retries", async () => {
    results.push({ data: { phone: "synthetic" }, error: null });
    state.sendText.mockResolvedValue({});
    await expect(deliver("whatsapp")).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(state.sendText).toHaveBeenCalledWith(
      expect.objectContaining({ shopId: "shop-a", deliveryRetries: 0, externalId: "event-a" }),
    );
    expect(filters).toContainEqual(["shop_id", "shop-a"]);
    expect(state.log).not.toHaveBeenCalledWith("whatsapp_notification_sent", expect.anything());
  });
  it.each(["google_sync", "push", "whatsapp"])(
    "rejects cross-shop payload before %s effects",
    async (channel) => {
      await expect(
        deliver(channel, { ...event, payload: { ...event.payload, shop_id: "shop-b" } }),
      ).rejects.toThrow("outbox_shop_scope_mismatch");
      expect(state.from).not.toHaveBeenCalled();
      expect(state.sendText).not.toHaveBeenCalled();
      expect(state.upsert).not.toHaveBeenCalled();
    },
  );
  it.each(["clients", "professionals"])(
    "propagates push %s lookup failure instead of declaring no recipients",
    async (table) => {
      if (table === "professionals") results.push({ data: null, error: null });
      results.push({ data: null, error: { message: "unavailable" } });
      await expect(
        deliver("push", { ...event, payload: { ...event.payload, professional_id: "pro-a" } }),
      ).rejects.toThrow(/push_.*_read_failed/);
      expect(state.push).not.toHaveBeenCalled();
      expect(state.metric).not.toHaveBeenCalled();
    },
  );
  it.each(["APPOINTMENT_CREATED", "APPOINTMENT_CANCELLED"])(
    "keeps Google %s uncertain when sync status persistence fails",
    async (eventType) => {
      results.push({ data: null, error: { message: "unavailable" } });
      await expect(
        deliver("google_sync", { ...event, event_type: eventType }),
      ).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
      expect(state.metric).not.toHaveBeenCalled();
      expect(filters).toContainEqual(["shop_id", "shop-a"]);
    },
  );
  it("reports Google success only after scoped persistence", async () => {
    await deliver("google_sync", { ...event, event_type: "APPOINTMENT_CREATED" });
    expect(state.upsert).toHaveBeenCalledWith("appointment-a", "shop-a");
    expect(state.metric).toHaveBeenCalledWith("g-success", 1);
  });
  it("does not count unsupported Google events as synchronization success", async () => {
    await deliver("google_sync", { ...event, event_type: "PAYMENT_CONFIRMED" });
    expect(state.metric).not.toHaveBeenCalled();
    expect(state.upsert).not.toHaveBeenCalled();
  });
});
