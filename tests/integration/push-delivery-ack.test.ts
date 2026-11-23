import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  from: vi.fn(),
  send: vi.fn(),
  log: vi.fn(),
  configure: vi.fn(),
}));
vi.mock("web-push", () => ({
  default: { setVapidDetails: state.configure, sendNotification: state.send },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: state.log } }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: state.from } }));
const subscription = {
  id: "sub-a",
  endpoint: "https://push.invalid/endpoint-secret",
  p256dh: "synthetic",
  auth: "synthetic",
};
let results: { data?: unknown; error?: unknown }[];
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("VAPID_PUBLIC_KEY", "synthetic-public");
  vi.stubEnv("VAPID_PRIVATE_KEY", "synthetic-private");
  results = [{ data: [subscription], error: null }];
  state.send.mockResolvedValue({ statusCode: 201 });
  state.from.mockImplementation(() => {
    const builder = {
      select: () => builder,
      delete: () => builder,
      eq: () => Promise.resolve(results.shift()),
      in: () => Promise.resolve(results.shift()),
    };
    return builder;
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("push provider and persistence receipts", () => {
  it.each([
    { data: null, error: { message: "unavailable" } },
    { data: null, error: null },
  ])("propagates subscriptions query failure before dispatch: %j", async (result) => {
    results = [result];
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).rejects.toThrow(
      "push_subscriptions_read_failed",
    );
    expect(state.send).not.toHaveBeenCalled();
  });
  it("accepts a confirmed empty subscription list", async () => {
    results = [{ data: [], error: null }];
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).resolves.toMatchObject({
      subscriptions: 0,
      sent: 0,
    });
    expect(state.send).not.toHaveBeenCalled();
  });
  it("keeps partial delivery uncertain without exposing endpoint/provider error", async () => {
    results = [{ data: [subscription, { ...subscription, id: "sub-b" }], error: null }];
    state.send.mockResolvedValueOnce({ statusCode: 201 }).mockRejectedValueOnce({
      statusCode: 503,
      body: "provider-secret",
      endpoint: subscription.endpoint,
    });
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).rejects.toThrow(
      "outbox_delivery_uncertain",
    );
    expect(state.send).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(state.log.mock.calls)).not.toMatch(/endpoint-secret|provider-secret/);
  });
  it("keeps the effect uncertain when stale-subscription cleanup fails after another delivery", async () => {
    results = [
      { data: [subscription, { ...subscription, id: "sub-b" }], error: null },
      { error: { message: "db unavailable" } },
    ];
    state.send
      .mockResolvedValueOnce({ statusCode: 201 })
      .mockRejectedValueOnce({ statusCode: 410 });
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).rejects.toThrow(
      "outbox_delivery_uncertain",
    );
    expect(state.send).toHaveBeenCalledTimes(2);
  });
  it("confirms all deliveries", async () => {
    const { sendPushToUser } = await import("@/lib/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).resolves.toMatchObject({
      configured: true,
      subscriptions: 1,
      sent: 1,
      failed: 0,
    });
  });
});
