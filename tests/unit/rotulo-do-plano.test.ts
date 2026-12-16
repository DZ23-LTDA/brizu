import { describe, expect, it } from "vitest";

import { TIERS, nomeComercial } from "@/lib/financeiro/billing/catalog";
import { rotuloDoPlano } from "@/lib/financeiro/billing/rotulo-do-plano";

/*
 * Selo de plano no cabeçalho do painel (PLANO-BRIZU 2.3 e 2.3f). Segue o estado
 * que o banco resolve (dz23_plan_state): o acesso decide o texto, e o tier só
 * dá o nome quando o plano pago está em dia.
 */
describe("rotuloDoPlano", () => {
  it.each(TIERS)("plano pago %s em dia: nome comercial do catálogo, sem alerta", (tier) => {
    expect(rotuloDoPlano({ tier, access: "FULL" })).toEqual({
      texto: nomeComercial(tier),
      alerta: false,
    });
  });

  it("plano pago com código desconhecido: nunca o código cru", () => {
    expect(rotuloDoPlano({ tier: "gold", access: "FULL" })).toEqual({
      texto: "Plano ativo",
      alerta: false,
    });
  });

  it("teste grátis", () => {
    expect(rotuloDoPlano({ tier: "free", access: "TRIAL" })).toEqual({
      texto: "Teste grátis",
      alerta: false,
    });
  });

  it.each(TIERS)(
    "plano %s com pagamento atrasado (carência): Pagamento pendente, com alerta",
    (tier) => {
      expect(rotuloDoPlano({ tier, access: "GRACE" })).toEqual({
        texto: "Pagamento pendente",
        alerta: true,
      });
    },
  );

  it.each([
    ["pro", "cancelado"],
    ["starter", "inadimplente (unpaid)"],
    ["free", "teste vencido"],
  ])("plano %s %s (modo de leitura): nunca o nome do plano nem Teste grátis", (tier) => {
    const selo = rotuloDoPlano({ tier, access: "RESTRICTED" });
    expect(selo).toEqual({ texto: "Modo de leitura", alerta: true });
    expect(selo?.texto).not.toBe(nomeComercial("pro"));
    expect(selo?.texto).not.toBe("Teste grátis");
  });

  it("acesso em minúsculas ou com espaço vale igual", () => {
    expect(rotuloDoPlano({ tier: "pro", access: "restricted" })?.texto).toBe("Modo de leitura");
    expect(rotuloDoPlano({ tier: "pro", access: " grace " })?.texto).toBe("Pagamento pendente");
  });

  it("estado desconhecido ou ausente: sem selo (nunca um palpite)", () => {
    expect(rotuloDoPlano({ tier: "pro", access: "OUTRO" })).toBeNull();
    expect(rotuloDoPlano(null)).toBeNull();
    expect(rotuloDoPlano(undefined)).toBeNull();
  });
});
