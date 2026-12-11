import { describe, it, expect } from "vitest";
import { paymentsApi } from "../../src/lib/contracts/payments-core.contract";

describe("Payments Core Contract", () => {
  it("should return BACKEND_NOT_IMPLEMENTED for getSettings", async () => {
    const result = await paymentsApi.getSettings("shop-123");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("BACKEND_NOT_IMPLEMENTED");
    }
  });

  it("should return BACKEND_NOT_IMPLEMENTED for getStripeOnboardingUrl", async () => {
    const result = await paymentsApi.getStripeOnboardingUrl("shop-123");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("BACKEND_NOT_IMPLEMENTED");
    }
  });

  it("should return BACKEND_NOT_IMPLEMENTED for listPayments", async () => {
    const result = await paymentsApi.listPayments("shop-123", {});
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("BACKEND_NOT_IMPLEMENTED");
    }
  });
});
