import { describe, it, expect } from "vitest";
import { TRIAL_DAYS, TRIAL_LABEL, trialEndsAt } from "@/lib/financeiro/billing/trial";

describe("TRIAL_DAYS (single source of truth Barber×Beleza)", () => {
  it("é 30 (decisão da dona, 2026-12-30)", () => {
    expect(TRIAL_DAYS).toBe(30);
  });
  it("rótulo de copy consistente", () => {
    expect(TRIAL_LABEL).toBe("30 dias");
  });
  it("trialEndsAt soma exatamente TRIAL_DAYS", () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    expect(trialEndsAt(from).toISOString()).toBe("2026-01-31T00:00:00.000Z");
  });
});
