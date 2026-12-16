import { describe, it, expect } from "vitest";
import { distanceKm, formatDistance } from "@/lib/comum/geo";

const SP = { lat: -23.5505, lng: -46.6333 };
const RJ = { lat: -22.9068, lng: -43.1729 };

describe("distanceKm (Haversine)", () => {
  it("retorna 0 para mesmo ponto", () => {
    expect(distanceKm(SP, SP)).toBeCloseTo(0, 5);
  });

  it("calcula ~360km entre São Paulo e Rio (±5km de tolerância)", () => {
    const d = distanceKm(SP, RJ);
    expect(d).toBeGreaterThan(355);
    expect(d).toBeLessThan(365);
  });

  it("é simétrico", () => {
    expect(distanceKm(SP, RJ)).toBeCloseTo(distanceKm(RJ, SP), 6);
  });
});

describe("formatDistance", () => {
  it("metros quando < 1km", () => {
    expect(formatDistance(0.4)).toBe("400m");
  });
  it("duas casas quando < 10km", () => {
    expect(formatDistance(4.567)).toBe("4.57km");
  });
  it("uma casa quando >= 10km", () => {
    expect(formatDistance(123.45)).toBe("123.5km");
  });
  it("string vazia para null/undefined/NaN/Infinity", () => {
    expect(formatDistance(null)).toBe("");
    expect(formatDistance(undefined)).toBe("");
    expect(formatDistance(NaN)).toBe("");
    expect(formatDistance(Infinity)).toBe("");
  });
});

describe("raio progressivo (regra de negócio do marketplace)", () => {
  // Simula a regra documentada: 25 → 50 → 100km; acima descarta.
  const RADIUS_STEPS = [25, 50, 100] as const;
  const shops = [
    { name: "A", coords: { lat: SP.lat + 0.05, lng: SP.lng } }, // ~5km
    { name: "B", coords: { lat: SP.lat + 0.3, lng: SP.lng } }, // ~33km
    { name: "C", coords: { lat: SP.lat + 0.7, lng: SP.lng } }, // ~78km
    { name: "D", coords: RJ }, // ~360km
  ];
  function shopsWithin(radius: number) {
    return shops.filter((s) => distanceKm(SP, s.coords) <= radius);
  }
  it("25km traz só A", () => {
    expect(shopsWithin(25).map((s) => s.name)).toEqual(["A"]);
  });
  it("50km traz A+B", () => {
    expect(shopsWithin(50).map((s) => s.name)).toEqual(["A", "B"]);
  });
  it("100km traz A+B+C (não traz RJ)", () => {
    expect(shopsWithin(RADIUS_STEPS[2]).map((s) => s.name)).toEqual(["A", "B", "C"]);
  });
});
