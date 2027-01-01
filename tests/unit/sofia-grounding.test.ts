import { describe, expect, it } from "vitest";
import {
  buildGroundedServiceCatalogReply,
  looksLikeServiceCatalogIntent,
} from "../../src/lib/sofia/sofia-grounding";

describe("Sofia service catalog grounding", () => {
  it.each([
    "Quais serviços vocês oferecem?",
    "Que serviços vocês têm?",
    "O que vocês fazem no salão?",
  ])("detects catalog intent: %s", (message) => {
    expect(looksLikeServiceCatalogIntent(message)).toBe(true);
  });

  it("does not treat a specific booking request as a catalog request", () => {
    expect(looksLikeServiceCatalogIntent("Quero agendar manicure amanhã")).toBe(false);
  });

  it("mentions only registered services", () => {
    const reply = buildGroundedServiceCatalogReply([
      { name: "Corte Feminino", price: 80 },
      { name: "Manicure", price: 45 },
    ]);

    expect(reply).toContain("Corte Feminino (R$ 80)");
    expect(reply).toContain("Manicure (R$ 45)");
    expect(reply).not.toMatch(/pedicure|maquiagem|barba/i);
  });

  it("never fabricates a catalog when the shop has none", () => {
    const reply = buildGroundedServiceCatalogReply([]);

    expect(reply).toContain("não tenho o catálogo");
    expect(reply).not.toMatch(/corte|barba/i);
  });
});
