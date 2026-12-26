import { afterEach, describe, expect, it, vi } from "vitest";
import { FAQ } from "@/lib/conteudo/faq-publico";
import { formatCents, formatMoney } from "@/lib/reais";
import { formatCents as formatCentsDoFormat } from "@/lib/comum/format";
import { STRIPE_CATALOG } from "@/data/stripe-catalog";

// um formatador só no teste: toLocaleString com opções cria um por chamada e, com
// milhares de valores, estoura o prazo do teste numa máquina carregada
const REFERENCIA = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const intl = (v: number) => REFERENCIA.format(v);

/** Sorteio com semente fixa: o mesmo conjunto de valores em toda execução. */
function sorteador(semente: number) {
  return () => (semente = (semente * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
}

afterEach(() => vi.restoreAllMocks());

describe("reais sem Intl (o formatador de moeda do Intl custa ~100 ms num celular lento)", () => {
  it("escreve igual ao Intl do V8 nos valores de borda e de arredondamento", () => {
    const valores = [
      0,
      -0,
      1e-7,
      -1e-7,
      0.004,
      0.005,
      0.015,
      0.125,
      1.005,
      2.675,
      49.9,
      99.99,
      999.995,
      1000,
      1234.56,
      -0.001,
      -0.005,
      -10,
      -1234.5,
      1e7,
      123456789.12,
      999999999999.99,
      9999999999999.99,
      5.35 * 0.5,
      0.1 + 0.2,
    ];
    // perto das fronteiras do centavo, em todas as magnitudes até 1e13, com sinal
    const fronteiras = [0.004, 0.0049999, 0.005, 0.0050001, 0.006, 0.125, 0.675, 0.9949999, 0.995];
    for (let k = 0; k <= 12; k++)
      for (const f of fronteiras)
        for (const m of [1, 3, 7]) valores.push(m * 10 ** k + f, -(m * 10 ** k + f));
    // decimais longos sorteados em todas as magnitudes, com e sem sinal
    const sorteio = sorteador(20261216);
    for (let i = 0; i < 3000; i++) {
      const v = sorteio() * 10 ** Math.floor(sorteio() * 13);
      valores.push(i % 2 ? v : -v, Math.round(v * 1000) / 1000);
    }
    const diferentes = valores
      .filter((v) => Math.abs(v) < 1e13 && formatMoney(v) !== intl(v))
      .map((v) => `${v}: ${formatMoney(v)} != ${intl(v)}`);
    for (let c = -2000; c <= 200000; c += 37)
      if (formatCents(c) !== intl(c / 100)) diferentes.push(`${c} centavos`);
    expect(diferentes).toEqual([]);
  });

  it("o texto escolhido fica escrito aqui, não só igual ao Intl do momento", () => {
    // se o motor mudar a regra, isto falha e a troca vira decisão explícita
    const NBSP = "\u00a0";
    expect(formatMoney(0.015)).toBe(`R$${NBSP}0,02`);
    expect(formatMoney(1.005)).toBe(`R$${NBSP}1,01`);
    expect(formatMoney(2.675)).toBe(`R$${NBSP}2,68`);
    expect(formatMoney(-0)).toBe(`-R$${NBSP}0,00`);
    expect(formatMoney(-0.001)).toBe(`-R$${NBSP}0,00`);
    expect(formatMoney(999.995)).toBe(`R$${NBSP}1.000,00`);
    expect(formatCents(123456789)).toBe(`R$${NBSP}1.234.567,89`);
  });

  it("valores que não são preço continuam com o Intl", () => {
    for (const v of [NaN, Infinity, -Infinity, 1e13, 1e15, 1e21])
      expect(formatMoney(v), String(v)).toBe(intl(v));
    expect(formatMoney(null)).toBe(intl(0));
    expect(formatMoney(undefined)).toBe(intl(0));
  });

  it("@/lib/format continua exportando a mesma função", () => {
    expect(formatCentsDoFormat).toBe(formatCents);
  });

  it("preço comum não cria formatador do Intl", async () => {
    // módulo novo: o formatador guardado por outro teste não esconde a criação
    vi.resetModules();
    const espiao = vi.spyOn(Intl, "NumberFormat");
    const reais = await import("@/lib/reais");
    reais.formatMoney(49.9);
    reais.formatCents(123456);
    expect(espiao).not.toHaveBeenCalled();
  });

  it("carregar o FAQ (pacote de toda página) não usa Intl nem toLocaleString", async () => {
    vi.resetModules();
    const espioes = [
      vi.spyOn(Intl, "NumberFormat"),
      vi.spyOn(Intl, "DateTimeFormat"),
      vi.spyOn(Number.prototype, "toLocaleString"),
    ];
    const faq = await import("@/lib/conteudo/faq-publico");
    expect(faq.FAQ.length).toBeGreaterThan(0);
    for (const espiao of espioes) expect(espiao).not.toHaveBeenCalled();
  });

  it("a pergunta de preço traz o menor e o maior plano, como antes", () => {
    const resposta = FAQ.map((f) => f.a).find((a) => a.includes("os planos vão de"));
    expect(resposta).toContain(intl(STRIPE_CATALOG.starter.prices.monthly.amountCents / 100));
    expect(resposta).toContain(intl(STRIPE_CATALOG.enterprise.prices.monthly.amountCents / 100));
  });
});
