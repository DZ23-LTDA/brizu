import { describe, expect, it } from "vitest";
import {
  ALLOWED_PRICE_IDS,
  BILLING_CYCLES,
  PLAN_TIERS,
  STRIPE_CATALOG,
  cycleDiscount,
  displayDiscountPercent,
  invertedCycles,
  monthlyEquivalentCents,
  priceFor,
  resolvePriceId,
} from "@/data/stripe-catalog";

/**
 * O catálogo é a fonte única de preço dos DOIS sites (Barber e Beleza).
 * Estes testes travam o contrato: mesmo `price_id`, mesmo valor, sem duplicata.
 */
describe("STRIPE_CATALOG", () => {
  it("cobre os 4 tiers e os 3 ciclos", () => {
    expect(PLAN_TIERS).toHaveLength(4);
    for (const tier of PLAN_TIERS) {
      for (const cycle of BILLING_CYCLES) {
        const p = priceFor(tier, cycle);
        expect(p.priceId).toMatch(/^price_[A-Za-z0-9]+$/);
        expect(p.amountCents).toBeGreaterThan(0);
        expect(Number.isInteger(p.amountCents)).toBe(true);
      }
      expect(STRIPE_CATALOG[tier].productId).toMatch(/^prod_[A-Za-z0-9]+$/);
    }
  });

  it("não repete price_id entre planos ou ciclos", () => {
    expect(ALLOWED_PRICE_IDS.size).toBe(PLAN_TIERS.length * BILLING_CYCLES.length);
  });

  it("não repete product_id entre planos", () => {
    const products = new Set(PLAN_TIERS.map((t) => STRIPE_CATALOG[t].productId));
    expect(products.size).toBe(PLAN_TIERS.length);
  });

  it("mantém exatamente os valores informados pelo cliente", () => {
    expect(priceFor("starter", "monthly").amountCents).toBe(7990);
    expect(priceFor("starter", "sixMonth").amountCents).toBe(40749);
    expect(priceFor("starter", "annual").amountCents).toBe(67116);

    expect(priceFor("pro", "monthly").amountCents).toBe(10990);
    expect(priceFor("pro", "sixMonth").amountCents).toBe(56049);
    expect(priceFor("pro", "annual").amountCents).toBe(92316);

    expect(priceFor("premium", "monthly").amountCents).toBe(16450);
    expect(priceFor("premium", "sixMonth").amountCents).toBe(83895);
    expect(priceFor("premium", "annual").amountCents).toBe(138180);

    expect(priceFor("enterprise", "monthly").amountCents).toBe(21990);
    expect(priceFor("enterprise", "sixMonth").amountCents).toBe(112149);
    expect(priceFor("enterprise", "annual").amountCents).toBe(184716);
  });

  it("resolvePriceId faz o caminho de volta", () => {
    for (const tier of PLAN_TIERS) {
      for (const cycle of BILLING_CYCLES) {
        expect(resolvePriceId(priceFor(tier, cycle).priceId)).toEqual({ tier, cycle });
      }
    }
    expect(resolvePriceId("price_desconhecido")).toBeNull();
    expect(resolvePriceId(null)).toBeNull();
  });
});

/**
 * Escada de preço — travada em teste executável.
 * Valores conferidos no dashboard da Stripe em 18/08/2026.
 */
describe("STRIPE_CATALOG — escada de preço", () => {
  it("nenhum ciclo longo é mais caro por mês que o mensal", () => {
    expect(invertedCycles()).toEqual([]);
  });

  it("ciclo mais longo é sempre mais barato por mês", () => {
    for (const tier of PLAN_TIERS) {
      const mensal = monthlyEquivalentCents(tier, "monthly");
      expect(monthlyEquivalentCents(tier, "sixMonth")).toBeLessThan(mensal);
      expect(monthlyEquivalentCents(tier, "annual")).toBeLessThan(
        monthlyEquivalentCents(tier, "sixMonth"),
      );
    }
  });

  it("desconto real é 30% no anual e 15% no semestral em todos os planos", () => {
    for (const tier of PLAN_TIERS) {
      expect(displayDiscountPercent(tier, "annual")).toBe(30);
      expect(displayDiscountPercent(tier, "sixMonth")).toBe(15);
      expect(displayDiscountPercent(tier, "monthly")).toBeNull();
      expect(cycleDiscount(tier, "annual")).toBeGreaterThan(0);
    }
  });

  it("preço sobe conforme o porte do plano, em todos os ciclos", () => {
    for (const cycle of BILLING_CYCLES) {
      const values = PLAN_TIERS.map((t) => priceFor(t, cycle).amountCents);
      expect(values).toEqual([...values].sort((a, b) => a - b));
    }
  });
});
