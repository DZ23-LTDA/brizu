import { describe, expect, it } from "vitest";
import {
  BILLING_CYCLES,
  PLAN_TIERS as TIERS_DO_CATALOGO,
  STRIPE_CATALOG,
} from "@/data/stripe-catalog";
import {
  CICLOS_VENDIDOS,
  DIAS_DO_CICLO,
  PLAN_TIERS,
  TIERS,
  cicloDoCatalogo,
  cicloVendido,
  mesesDoCiclo,
  nomeComercial,
  parsePlanCode,
  planCode,
  resolveStripePrice,
  valorCentavos,
} from "@/lib/financeiro/billing/catalog";
import { cicloDoCatalogo as cicloDoPixAutomatico } from "@/lib/financeiro/billing/pix-automatico";

describe("catálogo de planos (fonte única)", () => {
  it("tiers da entrada dos checkouts = tiers do catálogo da Stripe", () => {
    expect([...TIERS]).toEqual(TIERS_DO_CATALOGO);
    expect(PLAN_TIERS).toEqual(TIERS_DO_CATALOGO);
  });

  it("ciclos: ida e volta entre os dois vocabulários, sem perda", () => {
    for (const c of CICLOS_VENDIDOS) expect(cicloVendido(cicloDoCatalogo(c))).toBe(c);
    for (const c of BILLING_CYCLES) expect(cicloDoCatalogo(cicloVendido(c))).toBe(c);
    expect(cicloDoCatalogo("yearly")).toBe("annual");
    expect(mesesDoCiclo("sixMonth")).toBe(6);
    expect(DIAS_DO_CICLO).toEqual({ monthly: 31, sixMonth: 183, yearly: 366 });
  });

  it("valor sempre lido do catálogo (nunca derivado por desconto)", () => {
    for (const tier of PLAN_TIERS) {
      for (const c of CICLOS_VENDIDOS) {
        expect(valorCentavos(tier, c)).toBe(
          STRIPE_CATALOG[tier].prices[cicloDoCatalogo(c)].amountCents,
        );
      }
    }
  });

  it("código do plano: ida e volta; estrito (annual não vale em código gravado)", () => {
    for (const tier of PLAN_TIERS) {
      for (const c of CICLOS_VENDIDOS) {
        expect(parsePlanCode(planCode(tier, c))).toEqual({ tier, cycle: c });
      }
    }
    expect(() => parsePlanCode("pro_annual")).toThrow("INVALID_PLAN_CODE");
    expect(() => parsePlanCode("gold_monthly")).toThrow("INVALID_PLAN_CODE");
    expect(() => parsePlanCode("pro_weekly")).toThrow("INVALID_PLAN_CODE");
  });

  it("preço da Stripe: resolve por price_id e por lookup_key com o MESMO ciclo", () => {
    const semestralPro = STRIPE_CATALOG.pro.prices.sixMonth.priceId;
    // antes: por lookup_key o ciclo caía em "monthly" (só o price_id era olhado)
    // TEC-13: renovação/evento de assinatura com Price ANTIGO continua reconhecido
    expect(
      resolveStripePrice({ id: "price_1U5uoXFjgm63X9Z4Si4XGIPA", lookup_key: null }),
    ).toMatchObject({
      tier: "pro",
      cycle: "monthly",
    });
    expect(resolveStripePrice({ id: "price_outro", lookup_key: "pro_sixMonth" })).toMatchObject({
      tier: "pro",
      cycle: "sixMonth",
    });
    expect(resolveStripePrice({ id: semestralPro, lookup_key: null })).toMatchObject({
      tier: "pro",
      cycle: "sixMonth",
    });
    expect(resolveStripePrice(STRIPE_CATALOG.enterprise.prices.annual.priceId)).toMatchObject({
      tier: "enterprise",
      cycle: "yearly",
    });
    expect(
      resolveStripePrice({
        id: "x",
        lookup_key: null,
        metadata: { lovable_external_id: "premium_yearly" },
      }),
    ).toMatchObject({ tier: "premium", cycle: "yearly" });
  });

  it("o identificador gravado é o que resolveu, e resolve de novo igual", () => {
    const p = resolveStripePrice({ id: "price_fora", lookup_key: "pro_annual" });
    expect(p?.identificador).toBe("pro_annual");
    expect(resolveStripePrice(p!.identificador)).toMatchObject({ tier: "pro", cycle: "yearly" });
  });

  it("preço desconhecido = null (nunca cai num plano padrão)", () => {
    expect(resolveStripePrice({ id: "price_desconhecido", lookup_key: "vip_monthly" })).toBeNull();
    expect(resolveStripePrice(null)).toBeNull();
    expect(resolveStripePrice("")).toBeNull();
  });

  it("nome comercial vem dos planos do site", () => {
    expect(nomeComercial("starter")).toBe("1 Profissional");
  });

  it("guarda do Pix Automático usa a mesma tradução e recusa texto desconhecido", () => {
    expect(cicloDoPixAutomatico("yearly")).toBe("annual");
    expect(cicloDoPixAutomatico("annual")).toBe("annual");
    expect(() => cicloDoPixAutomatico("weekly")).toThrow("CICLO_DESCONHECIDO");
  });
});
