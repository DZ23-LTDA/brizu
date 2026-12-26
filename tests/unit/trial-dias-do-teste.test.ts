import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { TRIAL_DAYS, TRIAL_LABEL, trialEndsAt } from "@/lib/financeiro/billing/trial";

describe("TRIAL_DAYS (single source of truth Barber×Beleza)", () => {
  it("é 7 (decisão do dono, 2026-11-25)", () => {
    expect(TRIAL_DAYS).toBe(7);
  });
  it("rótulo de copy consistente", () => {
    expect(TRIAL_LABEL).toBe("7 dias");
  });
  it("o banco usa o mesmo prazo (padrão da coluna e reivindicação)", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001360_brizu_teste_gratis_7_dias.sql",
      "utf8",
    );
    expect(sql).toContain(
      `ALTER COLUMN trial_ends_at SET DEFAULT (now() + '${TRIAL_DAYS} days'::interval)`,
    );
    expect(sql.match(new RegExp(`interval '${TRIAL_DAYS} days'`, "g"))?.length).toBe(2);
    expect(sql).not.toContain("14 days");
  });
  it("trialEndsAt soma exatamente TRIAL_DAYS", () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    expect(trialEndsAt(from).toISOString()).toBe("2026-01-08T00:00:00.000Z");
  });
});
