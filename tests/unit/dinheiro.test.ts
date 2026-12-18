import { describe, expect, it } from "vitest";
import { centavosParaTexto, reaisParaCentavos } from "@/lib/financeiro/dinheiro";

describe("reaisParaCentavos", () => {
  it.each([
    // os quatro formatos pedidos
    ["1.234,56", 123456],
    ["1234,56", 123456],
    ["1234.56", 123456],
    ["R$ 1.234,56", 123456],
    // variações do mesmo valor
    ["R$1.234,56", 123456],
    ["r$ 1.234,56", 123456],
    ["  1.234,56  ", 123456],
    ["R$\u00a01.234,56", 123456], // espaço não-quebrável (o que o toLocaleString gera)
    // inteiros e milhar sem centavos
    ["1234", 123400],
    ["1.234", 123400],
    ["1.234.567,89", 123456789],
    ["0", 0],
    ["0,5", 50],
    ["0,05", 5],
    // uma casa decimal
    ["12,5", 1250],
    ["12.5", 1250],
    // casos que o Number(x.replace(",", ".")) antigo errava por ponto flutuante
    ["0,29", 29],
    ["1,15", 115],
    ["4,35", 435],
    ["19,99", 1999],
    ["1.005,10", 100510],
    // valores grandes até o limite do int4 (o tipo das colunas *_cents)
    ["9.999.999,99", 999999999],
    ["10.000.000,00", 1000000000],
    ["12345678", 1234567800],
    ["21.474.836,47", 2147483647],
    // zeros à esquerda não mudam o valor
    ["007,50", 750],
  ])("%j → %d centavos", (texto, esperado) => {
    expect(reaisParaCentavos(texto)).toBe(esperado);
  });

  it.each([
    "",
    "   ",
    "R$",
    "R$ ",
    "-10",
    "-1.234,56",
    "+10",
    "1,234", // 3 casas: ambíguo (milhar à americana ou decimal errado)
    "12,345",
    "1,234.56", // vírgula como milhar
    "1.234.56", // ponto repetido sem vírgula
    "1.23,45", // milhar mal agrupado
    "12.34.567",
    "1234.567", // 3 casas depois do ponto sem ser milhar válido
    "1.2345",
    "1,2,3",
    "12abc",
    "abc",
    "1 234,56", // espaço como milhar
    ",50",
    ".50",
    "10,",
    "10.",
    "1e3",
    "Infinity",
    "NaN",
    "0x10",
    "US$ 10",
    "10 R$",
    "21.474.836,48", // 1 centavo acima do int4
    "21474837",
    "123456789", // 9 dígitos de reais
    "1234567890,00",
  ])("%j é recusado (NaN)", (texto) => {
    expect(reaisParaCentavos(texto)).toBeNaN();
  });

  it("entrada que não é texto é recusada", () => {
    expect(reaisParaCentavos(undefined as unknown as string)).toBeNaN();
    expect(reaisParaCentavos(12 as unknown as string)).toBeNaN();
  });

  it("o resultado é sempre inteiro", () => {
    for (const t of ["0,01", "99,99", "123.456,78", "0.1", "1.234"]) {
      expect(Number.isInteger(reaisParaCentavos(t))).toBe(true);
    }
  });
});

describe("centavosParaTexto", () => {
  it.each([
    [0, "0,00"],
    [5, "0,05"],
    [50, "0,50"],
    [1999, "19,99"],
    [123400, "1.234,00"],
    [123456, "1.234,56"],
    [123456789, "1.234.567,89"],
    [999999999, "9.999.999,99"],
    [2147483647, "21.474.836,47"],
  ])("%d → %j", (c, texto) => {
    expect(centavosParaTexto(c)).toBe(texto);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2147483648])(
    "%p não é centavo válido: campo vazio",
    (c) => {
      expect(centavosParaTexto(c)).toBe("");
    },
  );

  it("ida e volta: o texto gerado é lido de volta no mesmo valor", () => {
    // todo valor que uma coluna int4 guarda volta nos mesmos centavos (edição sem mudar nada)
    for (const c of [0, 1, 99, 100, 1005, 123456, 100000000, 999999999, 1000000000, 2147483647]) {
      expect(reaisParaCentavos(centavosParaTexto(c))).toBe(c);
    }
  });
});
