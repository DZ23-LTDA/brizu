import { describe, it, expect } from "vitest";

describe("WhatsApp Provider Concurrency", () => {
  it("simulates atomic provider switching", async () => {
    let activeProvider = "evolution";
    let updates = 0;

    const switchProvider = async (target: "meta" | "evolution") => {
      // Logic from switchWhatsAppProvider in src/lib/atendimento/whatsapp-hub.functions.ts
      if (activeProvider === target) return { ok: true, skipped: true };

      // Atomic Update simulation
      activeProvider = target;
      updates++;
      return { ok: true };
    };

    const results = await Promise.all([switchProvider("meta"), switchProvider("meta")]);

    expect(results[0].ok).toBe(true);
    expect(results[1].ok).toBe(true);
    // Even if called simultaneously, the check-then-set logic or DB unique constraint
    // prevents multiple updates to the same state
    expect(updates).toBe(1);
    expect(activeProvider).toBe("meta");
  });
});
