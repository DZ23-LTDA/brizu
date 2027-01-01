import { describe, expect, it } from "vitest";

import {
  contaDaRecusa,
  formasDasPartes,
  restaDistribuir,
  trocoDe,
  type Parte,
} from "@/lib/financeiro/formas-de-pagamento";

const p = (forma: string, valor: string): Parte => ({ forma, valor });

describe("formasDasPartes", () => {
  it("soma exata: manda cada forma em centavos", () => {
    expect(formasDasPartes([p("cash", "60,00"), p("pix", "40,00")], 10000)).toEqual({
      formas: { cash: 6000, pix: 4000 },
    });
  });
  it("a mesma forma duas vezes vira uma só, somada", () => {
    expect(formasDasPartes([p("credit", "30,00"), p("credit", "20,00")], 5000)).toEqual({
      formas: { credit: 5000 },
    });
  });
  it.each([
    [[p("cash", "60,00"), p("pix", "39,99")], 10000, /Falta distribuir R\$\s0,01/],
    [[p("cash", "60,00"), p("pix", "40,01")], 10000, /R\$\s0,01 a mais/],
    [[p("cash", "60,00"), p("", "40,00")], 10000, /Escolha a forma/],
    [[p("cash", "60,00"), p("pix", "")], 10000, /Informe o valor/],
    [[p("cash", "60,00"), p("pix", "0,00")], 10000, /Informe o valor/],
    [[p("cash", "60,00"), p("pix", "1,234")], 10000, /Informe o valor/],
  ])("%j não segue", (partes, falta, erro) => {
    expect(formasDasPartes(partes, falta)).toEqual({ erro: expect.stringMatching(erro) });
  });
  it("sem saber quanto falta (cupom), manda e o banco confere", () => {
    expect(formasDasPartes([p("cash", "10,00"), p("pix", "5,00")], null)).toEqual({
      formas: { cash: 1000, pix: 500 },
    });
  });
});

it("restaDistribuir ignora o que ainda não dá para ler", () => {
  expect(restaDistribuir([p("cash", "60,00"), p("pix", "")], 10000)).toBe(4000);
  expect(restaDistribuir([p("cash", "60,00"), p("pix", "abc")], 10000)).toBe(4000);
});

it("troco: a mais, exato, a menos, vazio e ilegível", () => {
  expect(trocoDe("100,00", 6000)).toEqual({ troco: 4000 });
  expect(trocoDe("60,00", 6000)).toEqual({ troco: 0 });
  expect(trocoDe("50,00", 6000)).toEqual({ falta: 1000 });
  expect(trocoDe("", 6000)).toBeNull();
  expect(trocoDe("abc", 6000)).toBeNull();
});

it("contaDaRecusa lê o detalhe do banco, e não inventa conta quando ele não vem", () => {
  expect(
    contaDaRecusa({
      message: "formas_nao_somam",
      details: '{"total_cents": 4500, "falta_cents": 2500, "cupom_erro": null}',
    }),
  ).toEqual({ total: 4500, falta: 2500, cupomErro: null });
  expect(contaDaRecusa({ message: "formas_nao_somam", details: "x" })).toBeNull();
  expect(contaDaRecusa({ message: "outro erro", details: '{"falta_cents": 1}' })).toBeNull();
});
