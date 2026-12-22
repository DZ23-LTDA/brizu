import { describe, expect, it } from "vitest";
import { temDiaAberto } from "@/lib/agenda/expediente/expediente-da-loja";

describe("temDiaAberto", () => {
  it("só conta dia aberto com os dois horários", () => {
    expect(temDiaAberto([])).toBe(false);
    expect(temDiaAberto([{ closed: true, opens_at: "09:00", closes_at: "18:00" }])).toBe(false);
    expect(temDiaAberto([{ closed: false, opens_at: "09:00", closes_at: null }])).toBe(false);
    expect(temDiaAberto([{ closed: false, opens_at: null, closes_at: "18:00" }])).toBe(false);
    expect(temDiaAberto([{ closed: null, opens_at: "09:00", closes_at: "18:00" }])).toBe(false);
    expect(temDiaAberto([{ closed: false, opens_at: "09:00", closes_at: "18:00" }])).toBe(true);
  });

  it("abertura igual ao fechamento não é dia aberto; 00:00 às 00:00 e a virada de dia são (F20)", () => {
    expect(temDiaAberto([{ closed: false, opens_at: "10:00", closes_at: "10:00" }])).toBe(false);
    expect(temDiaAberto([{ closed: false, opens_at: "00:00", closes_at: "00:00" }])).toBe(true);
    expect(temDiaAberto([{ closed: false, opens_at: "18:00", closes_at: "02:00" }])).toBe(true);
  });

  it("basta um dia aberto entre os sete", () => {
    const fechado = { closed: true, opens_at: null, closes_at: null };
    const aberto = { closed: false, opens_at: "08:00", closes_at: "12:00" };
    expect(temDiaAberto([fechado, fechado, aberto, fechado])).toBe(true);
  });
});
