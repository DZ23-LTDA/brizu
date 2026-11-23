import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  publicFrom: vi.fn(),
  adminFrom: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  maybeSingle: vi.fn(),
  insert: vi.fn(),
  limit: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.publicFrom } }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: mocks.adminFrom },
}));
vi.mock("@/lib/rate-limit.server", () => ({
  checkRateLimit: mocks.limit,
  getClientIp: () => "fixture",
}));
import { recordCompletedBooking, recordMarketplaceEvent } from "@/lib/marketplace-analytics.server";
import { trackMarketplaceEvent } from "@/lib/marketplace-analytics";

const shopId = "8168d0a4-7279-4359-8454-242311f7d2e3";
const appointmentId = "c213de84-1f5b-4fb8-a48f-5c3206427731";
function request(body: unknown, origin = "http://localhost") {
  return new Request("http://localhost/api/public/marketplace-event", {
    method: "POST",
    headers: { origin },
    body: JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SUPABASE_URL", "http://localhost");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-only");
  vi.stubEnv("SB_SERVICE_ROLE_KEY", "");
  const query = { select: mocks.select, eq: mocks.eq, maybeSingle: mocks.maybeSingle };
  mocks.publicFrom.mockReturnValue(query);
  mocks.select.mockReturnValue(query);
  mocks.eq.mockReturnValue(query);
  mocks.maybeSingle.mockResolvedValue({ data: { shop_id: shopId }, error: null });
  mocks.adminFrom.mockReturnValue({ insert: mocks.insert });
  mocks.insert.mockResolvedValue({ error: null });
  mocks.limit.mockResolvedValue({ allowed: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("marketplace telemetry boundary", () => {
  it("checks the public Barber projection and strips arbitrary metadata/contact fields", async () => {
    await recordMarketplaceEvent(
      request({
        event: "shop_view",
        shopId,
        metadata: { phone: "forbidden", token: "forbidden" },
        source: "forged",
        user_agent: "forged",
      }),
    );
    expect(mocks.publicFrom).toHaveBeenCalledWith("barber_catalog_profiles_scoped");
    expect(mocks.select).toHaveBeenCalledWith("shop_id");
    expect(mocks.eq).toHaveBeenCalledWith("shop_id", shopId);
    expect(mocks.insert).toHaveBeenCalledWith({
      event_type: "shop_view",
      shop_id: shopId,
      source: "marketplace",
      metadata: {},
    });
  });
  it.each(["hidden", "other-product"])("does not record a %s shop", async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    await recordMarketplaceEvent(request({ event: "shop_view", shopId }));
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("rejects forged completion, cross-origin and oversized payloads before database access", async () => {
    await recordMarketplaceEvent(request({ event: "booking_completed", shopId }));
    await recordMarketplaceEvent(
      request({ event: "shop_view", shopId }, "https://foreign.example"),
    );
    await recordMarketplaceEvent(request({ event: "search", metadata: "x".repeat(1025) }));
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("allows a bounded global search but refuses shop events without a shop", async () => {
    await recordMarketplaceEvent(request({ event: "search" }));
    await recordMarketplaceEvent(request({ event: "shop_view" }));
    expect(mocks.insert).toHaveBeenCalledTimes(1);
    expect(mocks.limit).toHaveBeenCalledWith("marketplace-event:fixture", 60, 3600);
  });
  it("fails closed on rate limits and isolates dependency outages", async () => {
    mocks.limit.mockResolvedValueOnce({ allowed: false }).mockRejectedValueOnce(Error("offline"));
    await recordMarketplaceEvent(request({ event: "shop_view", shopId }));
    await expect(
      recordMarketplaceEvent(request({ event: "shop_view", shopId })),
    ).resolves.toBeUndefined();
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("deduplicates trusted booking completion by appointment, including concurrent replays", async () => {
    mocks.limit.mockResolvedValueOnce({ allowed: true }).mockResolvedValue({ allowed: false });
    await Promise.all([
      recordCompletedBooking(appointmentId, shopId),
      recordCompletedBooking(appointmentId, shopId),
    ]);
    expect(mocks.limit).toHaveBeenCalledWith(`marketplace-booking:${appointmentId}`, 1, 86400);
    expect(mocks.insert).toHaveBeenCalledTimes(1);
    expect(mocks.insert).toHaveBeenCalledWith({
      event_type: "booking_completed",
      shop_id: shopId,
      source: "booking_wizard",
      metadata: {},
    });
  });
  it("skips telemetry without private credentials", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    await recordMarketplaceEvent(request({ event: "search" }));
    await recordCompletedBooking(appointmentId, shopId);
    expect(mocks.limit).not.toHaveBeenCalled();
  });
  it("client uses the same-origin route with no arbitrary data or completion assertion", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    await trackMarketplaceEvent({ event: "shop_view", shopId, metadata: { phone: "discard" } });
    await trackMarketplaceEvent({ event: "booking_completed", shopId });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/public/marketplace-event");
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toEqual({ event: "shop_view", shopId });
  });
});
