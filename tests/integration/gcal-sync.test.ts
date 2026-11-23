import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import {
  upsertEventForAppointment,
  deleteEventForAppointment,
} from "../../src/lib/google-calendar.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import { supabaseAdmin } from "../../src/integrations/supabase/client.server";

vi.mock("../../src/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: vi.fn(),
  },
}));

vi.mock("../../src/lib/quest/google-calendar-api.server", () => ({
  getCalendarTokenRow: vi.fn().mockResolvedValue({ calendar_id: "primary" }),
  getValidAccessToken: vi.fn().mockResolvedValue("valid-token"),
}));

describe("Google Calendar Appointment Sync", () => {
  // Encadeamento do PostgREST reduzido ao que estes testes exercitam.
  let mockSupabase: Record<string, Mock>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    mockSupabase = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { id: "saved" }, error: null }),
      update: vi.fn().mockReturnThis(),
    };
    // `never` satisfaz a assinatura real do builder sem recorrer a `any`.
    vi.mocked(supabaseAdmin.from).mockReturnValue(mockSupabase as never);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("should sync a new appointment to Google Calendar", async () => {
    const aptId = "apt-123";

    // Mock appointment data
    mockSupabase.maybeSingle.mockResolvedValueOnce({
      data: {
        id: aptId,
        shop_id: "shop-a",
        starts_at: "2026-08-20T10:00:00Z",
        ends_at: "2026-08-20T11:00:00Z",
        professional_id: "prof-123",
        google_event_id: null,
        clients: { name: "Test Client", phone: "123" },
        services: { name: "Barba" },
      },
    });

    // Mock GCal API response
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "g-evt-456" }),
    } as Response);

    const result = await upsertEventForAppointment(aptId);

    expect(result.ok).toBe(true);
    expect(result.eventId).toBe("g-evt-456");
    expect(mockSupabase.is).toHaveBeenCalledWith("google_event_id", null);
    expect(mockSupabase.update).toHaveBeenCalledWith(
      expect.objectContaining({
        google_event_id: "g-evt-456",
      }),
    );
  });

  const appointment = {
    id: "apt-a",
    shop_id: "shop-a",
    professional_id: "pro-a",
    starts_at: "2026-09-30T12:00:00Z",
    ends_at: "2026-09-30T12:30:00Z",
    google_event_id: null,
    clients: null,
    services: null,
    notes: null,
  };

  it.each([
    { data: null, error: { message: "write unavailable" } },
    { data: null, error: null },
  ])(
    "does not claim Google creation succeeded without a persisted receipt: %j",
    async (failure) => {
      mockSupabase.maybeSingle
        .mockResolvedValueOnce({ data: appointment, error: null })
        .mockResolvedValueOnce(failure);
      vi.mocked(fetch).mockResolvedValue(
        new Response(JSON.stringify({ id: "google-created" }), { status: 200 }),
      );
      await expect(upsertEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
        OutboxDeliveryUncertainError,
      );
      expect(fetch).toHaveBeenCalledOnce();
      expect(mockSupabase.eq).toHaveBeenCalledWith("shop_id", "shop-a");
    },
  );

  it.each([null, {}, { id: "" }])(
    "rejects a successful response without usable Google id: %j",
    async (body) => {
      mockSupabase.maybeSingle.mockResolvedValueOnce({ data: appointment, error: null });
      vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
      await expect(upsertEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
        OutboxDeliveryUncertainError,
      );
      expect(mockSupabase.update).not.toHaveBeenCalled();
    },
  );

  it("does not retry a transport failure whose Google creation outcome is unknown", async () => {
    mockSupabase.maybeSingle.mockResolvedValueOnce({ data: appointment, error: null });
    vi.mocked(fetch).mockRejectedValue(new Error("connection lost after send"));
    await expect(upsertEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
      OutboxDeliveryUncertainError,
    );
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("keeps deletion uncertain if clearing the Google id cannot be confirmed", async () => {
    mockSupabase.maybeSingle
      .mockResolvedValueOnce({
        data: { ...appointment, google_event_id: "google-existing" },
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: { message: "unavailable" } });
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 204 }));
    await expect(deleteEventForAppointment("apt-a", "shop-a")).rejects.toBeInstanceOf(
      OutboxDeliveryUncertainError,
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(mockSupabase.eq).toHaveBeenCalledWith("google_event_id", "google-existing");
  });

  it.each([upsertEventForAppointment, deleteEventForAppointment])(
    "does not contact Google when the scoped appointment query fails",
    async (sync) => {
      mockSupabase.maybeSingle.mockResolvedValueOnce({
        data: null,
        error: { message: "unavailable" },
      });
      await expect(sync("apt-a", "shop-a")).resolves.toEqual({
        ok: false,
        reason: "appointment_read_failed",
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
