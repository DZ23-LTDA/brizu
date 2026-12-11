import { describe, expect, it } from "vitest";

import { previstoAoFechar, totalRecebidoCentavos, valorDaComanda } from "@/lib/comanda-valores";

// R27: comandas.total_cents JÁ é o líquido (gatilho refresh_open_comanda_total na
// aberta, dz23_close_comanda na fechada). A lista de comandas e a Sofia
// subtraíam discount_cents de novo e mostravam menos que o recebido.

describe("valorDaComanda", () => {
  it("é o total_cents, sem subtrair o desconto de novo", () => {
    // subtotal 500, desconto 120: o banco grava total 380 e desconto 120
    expect(valorDaComanda({ total_cents: 380 })).toBe(380);
  });

  it("nulo ou inválido vira 0, nunca negativo", () => {
    expect(valorDaComanda({ total_cents: null })).toBe(0);
    expect(valorDaComanda({ total_cents: undefined })).toBe(0);
    expect(valorDaComanda({ total_cents: Number.NaN })).toBe(0);
    expect(valorDaComanda({ total_cents: -10 })).toBe(0);
  });
});

describe("previstoAoFechar (mesma regra de dz23_close_comanda)", () => {
  const itens = [{ total_cents: 300 }, { total_cents: 200 }];

  it("soma dos itens menos o desconto digitado", () => {
    expect(previstoAoFechar(itens, { centavos: 120, temCupom: false })).toBe(380);
  });

  it("sem desconto: a soma dos itens", () => {
    expect(previstoAoFechar(itens, { centavos: null, temCupom: false })).toBe(500);
  });

  it("desconto maior que a soma fica limitado a ela (total 0)", () => {
    expect(previstoAoFechar(itens, { centavos: 900, temCupom: false })).toBe(0);
  });

  it("desconto negativo vira 0", () => {
    expect(previstoAoFechar(itens, { centavos: -50, temCupom: false })).toBe(500);
  });

  it("com cupom ou desconto ilegível não prevê (o servidor calcula)", () => {
    expect(previstoAoFechar(itens, { centavos: 120, temCupom: true })).toBeNull();
    expect(previstoAoFechar(itens, { centavos: Number.NaN, temCupom: false })).toBeNull();
  });
});

describe("totalRecebidoCentavos", () => {
  it("soma total_cents das fechadas, sem descontar de novo", () => {
    // 380 (500 - 120) + 1000 sem desconto + 0 (cupom cobriu tudo)
    expect(
      totalRecebidoCentavos([{ total_cents: 380 }, { total_cents: 1000 }, { total_cents: 0 }]),
    ).toBe(1380);
  });

  it("lista vazia: 0", () => {
    expect(totalRecebidoCentavos([])).toBe(0);
  });
});
