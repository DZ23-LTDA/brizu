import { describe, expect, it } from "vitest";
import { DOLAR_DA_CONTA, PRECOS_DE_IA } from "@/data/precos-de-ia";
import {
  ATENCAO_SEM_MENSALIDADE_CENTAVOS,
  gastoDeIa,
  nivelDoGasto,
  type LinhaDeUso,
  gastoDeWhatsapp,
} from "@/lib/plataforma/custo-de-ia";

const linha = (mudanca: Partial<LinhaDeUso> = {}): LinhaDeUso => ({
  shop_id: "loja",
  feature: "sofia_whatsapp",
  provider: "openai",
  model: "gpt-6-luna",
  chamadas: 10,
  sem_medida: 0,
  perdidos: 0,
  prompt_tokens: 1_000_000,
  cached_tokens: 0,
  completion_tokens: 1_000_000,
  audio_segundos: 0,
  caracteres: 0,
  ...mudanca,
});
const reais = (dolares: number) => Math.round(dolares * DOLAR_DA_CONTA.reais * 100);

describe("gasto estimado", () => {
  it("entrada e saída pelo preço do modelo, com o cache mais barato", () => {
    expect(gastoDeIa([linha()], "2027-01")).toMatchObject({
      centavos: reais(0.6),
      parcial: false,
    });
    expect(gastoDeIa([linha({ cached_tokens: 400_000 })], "2027-01").centavos).toBe(
      reais(0.6 * 0.1 + 0.4 * 0.01 + 0.5),
    );
  });

  it("vale o preço do primeiro dia do mês", () => {
    const l = [linha({ provider: "gemini", model: "gemini-3.6-flash" })];
    expect(gastoDeIa(l, "2026-12").centavos).toBe(reais(4.5));
    expect(gastoDeIa(l, "2027-01").centavos).toBe(reais(9));
  });

  it.each([
    ["sem preço", linha({ model: "modelo-novo" }), { semPreco: ["modelo-novo"] }],
    ["áudio", linha({ audio_segundos: 40 }), { semPreco: ["gpt-6-luna"] }],
    ["voz", linha({ caracteres: 900 }), { semPreco: ["gpt-6-luna"] }],
    ["sem medida", linha({ sem_medida: 3 }), { semMedida: 3 }],
    [
      "sem gravar",
      linha({ provider: null, model: null, chamadas: 0, perdidos: 2 }),
      { perdidos: 2 },
    ],
  ])("%s: o gasto vira 'pelo menos', nunca zero calado", (_, l, falta) => {
    expect(gastoDeIa([linha(), l], "2027-01")).toMatchObject({ parcial: true, ...falta });
  });

  it("texto e áudio no mesmo grupo: os tokens continuam contando e o gasto vira 'pelo menos'", () => {
    const so = gastoDeIa([linha()], "2027-01").centavos;
    const misto = gastoDeIa([linha({ audio_segundos: 40 })], "2027-01");
    expect(so).toBeGreaterThan(0);
    expect(misto).toMatchObject({ centavos: so, parcial: true });
  });

  it("o motor próprio não tem conta por uso e não deixa a soma parcial", () => {
    const g = gastoDeIa([linha({ provider: "ollama", model: "qwen", sem_medida: 10 })], "2027-01");
    expect(g).toMatchObject({ centavos: 0, parcial: false, proprias: 10, semPreco: [] });
  });
});

it("aviso: 30% e 100% do que paga; quem não paga, a partir de R$ 23,97", () => {
  expect([2999, 3000, 9999, 10000].map((c) => nivelDoGasto(c, 10000))).toEqual([
    "normal",
    "atencao",
    "atencao",
    "prejuizo",
  ]);
  expect(ATENCAO_SEM_MENSALIDADE_CENTAVOS).toBe(2397);
  expect([2396, 2397, 50000].map((c) => nivelDoGasto(c, 0))).toEqual([
    "normal",
    "atencao",
    "atencao",
  ]);
});

it("todo preço tem página oficial, dia da consulta e linhas em ordem de data", () => {
  for (const [modelo, { fonte, consultadoEm, precos }] of Object.entries(PRECOS_DE_IA)) {
    expect(fonte, modelo).toMatch(/^https:\/\//);
    expect(consultadoEm, modelo).toMatch(/^20\d\d-\d\d-\d\d$/);
    const datas = precos.map((p) => p.desde ?? "");
    expect(datas, modelo).toEqual([...datas].sort());
  }
});

describe("gasto de WhatsApp", () => {
  it("sem tarifa não inventa valor; com tarifa arredonda o total, e não cada mensagem", () => {
    expect(gastoDeWhatsapp(100, null)).toEqual({ mensagens: 100, centavos: null });
    expect(gastoDeWhatsapp(100, 0)).toEqual({ mensagens: 100, centavos: 0 });
    expect(gastoDeWhatsapp(101, 4.25)).toEqual({ mensagens: 101, centavos: 429 });
  });
});
