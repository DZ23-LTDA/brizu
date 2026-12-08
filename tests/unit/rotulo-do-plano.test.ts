import { describe, expect, it } from "vitest";

import { TIERS, nomeComercial } from "@/lib/billing/catalog";
import { rotuloDoPlano } from "@/lib/billing/rotulo-do-plano";

/*
 * Selo de plano no cabeçalho do painel (PLANO-BRIZU 2.3): a loja recém-criada
 * está em teste grátis com `plan = 'free'`, e o cabeçalho mostrava "free".
 */
const agora = new Date("2026-12-08T12:00:00Z");
const amanha = "2026-12-09T12:00:00Z";
const ontem = "2026-12-07T12:00:00Z";

describe("rotuloDoPlano", () => {
  it("loja free dentro do teste: Teste grátis", () => {
    expect(rotuloDoPlano({ plan: "free", trial_ends_at: amanha }, agora)).toBe("Teste grátis");
  });

  it("sem plano gravado dentro do teste: Teste grátis", () => {
    expect(rotuloDoPlano({ plan: null, trial_ends_at: amanha }, agora)).toBe("Teste grátis");
  });

  it("teste vencido sem plano pago: Sem plano (nunca o valor cru)", () => {
    expect(rotuloDoPlano({ plan: "free", trial_ends_at: ontem }, agora)).toBe("Sem plano");
    expect(rotuloDoPlano({ plan: "FREE", trial_ends_at: null }, agora)).toBe("Sem plano");
  });

  it.each(TIERS)("plano pago %s: nome comercial do catálogo, nunca o código", (tier) => {
    const rotulo = rotuloDoPlano({ plan: tier, trial_ends_at: ontem }, agora);
    expect(rotulo).toBe(nomeComercial(tier));
    expect(rotulo?.toLowerCase()).not.toBe(tier);
    // mesmo com o teste ainda correndo, o plano pago vale
    expect(rotuloDoPlano({ plan: tier, trial_ends_at: amanha }, agora)).toBe(nomeComercial(tier));
  });

  it("código desconhecido não aparece cru", () => {
    expect(rotuloDoPlano({ plan: "gold", trial_ends_at: ontem }, agora)).toBe("Sem plano");
    expect(rotuloDoPlano({ plan: "gold", trial_ends_at: amanha }, agora)).toBe("Teste grátis");
  });

  it("sem plano nem teste: sem selo", () => {
    expect(rotuloDoPlano({ plan: null, trial_ends_at: null }, agora)).toBeNull();
    expect(rotuloDoPlano({}, agora)).toBeNull();
  });

  it("data de fim inválida não vira teste", () => {
    expect(rotuloDoPlano({ plan: "free", trial_ends_at: "não é data" }, agora)).toBe("Sem plano");
  });
});
