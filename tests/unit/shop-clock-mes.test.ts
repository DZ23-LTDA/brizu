import { describe, expect, it } from "vitest";

import { inicioDoMes, inicioDoMesSeguinte } from "@/lib/shop-clock";

// Limites do mês para a aba Mês da agenda (PLANO-BRIZU 2.3a).
describe("inicioDoMes / inicioDoMesSeguinte", () => {
  it.each([
    ["2026-12-08", "2026-12-01", "2027-01-01"],
    ["2026-01-31", "2026-01-01", "2026-02-01"],
    ["2028-02-29", "2028-02-01", "2028-03-01"],
    ["2026-12-01", "2026-12-01", "2027-01-01"],
  ])("%s: %s até %s", (dia, inicio, seguinte) => {
    expect(inicioDoMes(dia)).toBe(inicio);
    expect(inicioDoMesSeguinte(dia)).toBe(seguinte);
  });

  it("data inválida é recusada", () => {
    expect(() => inicioDoMes("2026-02-31")).toThrow(/data inválida/);
    expect(() => inicioDoMesSeguinte("ontem")).toThrow(/data inválida/);
  });
});
