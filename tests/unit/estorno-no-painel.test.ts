import { describe, expect, it } from "vitest";

import { saldoEstornavel } from "@/lib/financeiro/pagamento-agendamento";

describe("saldoEstornavel (botão Estornar do painel)", () => {
  it("pago inteiro: devolve o valor todo", () => {
    expect(saldoEstornavel({ status: "PAID", amount_cents: 6000, refunded_cents: 0 })).toBe(6000);
    expect(saldoEstornavel({ status: "PAID", amount_cents: 6000, refunded_cents: null })).toBe(
      6000,
    );
  });

  it("estornado em parte: só o que falta", () => {
    expect(
      saldoEstornavel({ status: "PARTIALLY_REFUNDED", amount_cents: 6000, refunded_cents: 2500 }),
    ).toBe(3500);
  });

  it("sem dinheiro recebido ou já devolvido: nada a estornar (botão some)", () => {
    for (const status of ["REFUNDED", "PENDING", "PROCESSING", "FAILED", "EXPIRED", "CHARGEBACK"]) {
      expect(saldoEstornavel({ status, amount_cents: 6000, refunded_cents: 0 })).toBe(0);
    }
    expect(saldoEstornavel({ status: "PAID", amount_cents: 6000, refunded_cents: 9000 })).toBe(0);
  });
});
