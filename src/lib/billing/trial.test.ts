import { describe, it, expect } from "vitest";
import { TRIAL_DAYS, TRIAL_LABEL, trialEndsAt } from "./trial";

describe("TRIAL_DAYS (single source of truth Barber×Beleza)", () => {
  it("é 14 (paridade comercial e default do banco now()+14 days)", () => {
    expect(TRIAL_DAYS).toBe(14);
  });
  it("rótulo de copy consistente", () => {
    expect(TRIAL_LABEL).toBe("14 dias");
  });
  it("trialEndsAt soma exatamente TRIAL_DAYS", () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    expect(trialEndsAt(from).toISOString()).toBe("2026-01-15T00:00:00.000Z");
  });
});
