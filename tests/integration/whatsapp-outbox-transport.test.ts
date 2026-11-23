import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendText } from "@/lib/whatsapp-hub.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
const state = vi.hoisted(() => ({ from: vi.fn(), evolution: vi.fn(), meta: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: state.from } }));
vi.mock("@/lib/evolution.server", () => ({ sendTextForShop: state.evolution }));
vi.mock("@/lib/meta-whatsapp.server", () => ({ sendMetaText: state.meta }));
let provider: string;
beforeEach(() => {
  vi.clearAllMocks();
  provider = "evolution";
  state.evolution.mockResolvedValue({ sent: true, externalId: "receipt-a" });
  state.meta.mockResolvedValue({ sent: true, messageId: "receipt-a" });
  state.from.mockImplementation((table: string) => {
    const builder = {
      select: () => builder,
      eq: () => builder,
      maybeSingle: () =>
        Promise.resolve({
          data:
            table === "shops"
              ? { id: "shop-a", active_whatsapp_provider: provider, whatsapp_status: "connected" }
              : {
                  enabled: true,
                  config: { phone_number_id: "synthetic" },
                  secret_refs: { access_token: "synthetic-test-only" },
                },
          error: null,
        }),
    };
    return builder;
  });
});
const input = { to: "synthetic", text: "fixture", shopId: "shop-a", deliveryRetries: 0 };
describe("WhatsApp outbox transport acknowledgements", () => {
  it("sends exactly once through Evolution with transport retries disabled", async () => {
    await expect(sendText(input)).resolves.toEqual({ id: "receipt-a", status: "sent" });
    expect(state.evolution).toHaveBeenCalledOnce();
    expect(state.evolution).toHaveBeenCalledWith("shop-a", "synthetic", "fixture", { retries: 0 });
  });
  it("keeps the historical default retry behavior for other callers", async () => {
    await sendText({ to: "synthetic", text: "fixture", shopId: "shop-a" });
    expect(state.evolution).toHaveBeenCalledWith("shop-a", "synthetic", "fixture", {});
  });
  it("rejects a definitive pre-send missing provider without claiming delivery", async () => {
    state.evolution.mockResolvedValue({ sent: false, skipped: "provider_not_configured" });
    await expect(sendText(input)).rejects.toThrow("whatsapp_evolution_delivery_failed");
  });
  it.each([{ sent: false, skipped: "send_error" }, { sent: true }])(
    "preserves an uncertain Evolution outcome for reconciliation: %j",
    async (result) => {
      state.evolution.mockResolvedValue(result);
      await expect(sendText(input)).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    },
  );
  it.each([{ sent: false, error: "untrusted provider response" }, { sent: true }])(
    "preserves an uncertain Meta outcome without exposing the response: %j",
    async (result) => {
      provider = "meta";
      state.meta.mockResolvedValue(result);
      await expect(sendText(input)).rejects.toThrow("outbox_delivery_uncertain");
    },
  );
});
