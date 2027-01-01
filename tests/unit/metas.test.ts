import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FUNCOES_DE_TODO_PLANO } from "@/data/planos";
import {
  andamentoDosAtendimentos,
  andamentoDoValor,
  lerCamposDaMeta,
  textoDaMeta,
  type Realizado,
} from "@/lib/financeiro/metas";

const feito = (r: Partial<Realizado>): Realizado => ({
  atendimentos_centavos: 0,
  sessoes_centavos: 0,
  atendimentos: 0,
  ...r,
});
const valor = (valor_centavos: number | null) => ({ valor_centavos, atendimentos: null });
const quantidade = (atendimentos: number | null) => ({ valor_centavos: null, atendimentos });
const texto = (t: string | null | undefined) => t?.replace(/\u00a0/g, " ");

describe("andamento da meta", () => {
  it("a sessão de pacote soma no valor", () => {
    const a = andamentoDoValor(
      valor(100_000),
      feito({ atendimentos_centavos: 40_000, sessoes_centavos: 10_000 }),
    );
    expect(texto(a?.feito)).toBe("R$ 500,00");
    expect(a?.percentual).toBe(50);
    expect(texto(a?.falta)).toBe("faltam R$ 500,00");
  });

  it("um centavo a menos não é meta alcançada", () => {
    const a = andamentoDoValor(valor(500_000), feito({ atendimentos_centavos: 499_999 }));
    expect(a?.percentual).toBe(99);
    expect(texto(a?.falta)).toBe("faltam R$ 0,01");
  });

  it("a porcentagem não perde um ponto na conta com fração (29 de 100)", () => {
    expect(andamentoDosAtendimentos(quantidade(100), feito({ atendimentos: 29 }))?.percentual).toBe(
      29,
    );
  });

  it("alcançada e passada: 100, e mostra o feito de verdade", () => {
    const a = andamentoDosAtendimentos(quantidade(80), feito({ atendimentos: 95 }));
    expect(a).toEqual({
      feito: "95 atendimentos",
      meta: "80 atendimentos",
      percentual: 100,
      falta: null,
    });
  });

  it("singular quando falta um", () => {
    expect(andamentoDosAtendimentos(quantidade(2), feito({ atendimentos: 1 }))?.falta).toBe(
      "falta 1 atendimento",
    );
    expect(andamentoDosAtendimentos(quantidade(22), feito({ atendimentos: 1 }))?.falta).toBe(
      "faltam 21 atendimentos",
    );
    const quase = andamentoDoValor(valor(50_000), feito({ atendimentos_centavos: 49_900 }));
    expect(texto(quase?.falta)).toBe("falta R$ 1,00");
  });

  it("meta não definida não tem andamento", () => {
    expect(andamentoDoValor(quantidade(10), feito({}))).toBeNull();
    expect(andamentoDosAtendimentos(valor(10), feito({}))).toBeNull();
  });
});

describe("campos da meta", () => {
  it.each([
    ["5.000", "80", { valor_centavos: 500_000, atendimentos: 80 }],
    ["", " 80 ", { valor_centavos: null, atendimentos: 80 }],
    ["1.234,56", "", { valor_centavos: 123_456, atendimentos: null }],
    ["", "", { valor_centavos: null, atendimentos: null }],
  ])("%j e %j", (v, a, meta) => {
    expect(lerCamposDaMeta(v, a)).toEqual({ meta });
  });

  it.each(["0", "1,234", "-5", "abc", "99.999.999,00"])("recusa o valor %j", (v) => {
    expect(lerCamposDaMeta(v, "10")).toHaveProperty("erros.valor");
  });

  it.each(["0", "10,5", "-1", "1e3", "10000", "dez"])("recusa a quantidade %j", (a) => {
    expect(lerCamposDaMeta("100", a)).toHaveProperty("erros.atendimentos");
  });

  it("aponta os dois campos de uma vez", () => {
    const lido = lerCamposDaMeta("0", "0");
    expect("erros" in lido && Object.keys(lido.erros)).toEqual(["valor", "atendimentos"]);
  });
});

it("texto da meta", () => {
  expect(texto(textoDaMeta({ valor_centavos: 500_000, atendimentos: 1 }))).toBe(
    "R$ 5.000,00 e 1 atendimento",
  );
  expect(textoDaMeta({ valor_centavos: null, atendimentos: null })).toBe("sem meta");
});

describe("o que a página inicial e a de planos prometem", () => {
  const vitrine = readFileSync("src/components/marketing/vitrine-sistema.tsx", "utf8");
  const cartao = /titulo: "Metas da equipe",\s*texto:\s*"([^"]+)"/.exec(vitrine)?.[1] ?? "";
  const plano = FUNCOES_DE_TODO_PLANO.find((f) => /metas/.test(f)) ?? "";
  it.each([
    ["página inicial", cartao],
    ["planos", plano],
  ])("%s: valor e atendimentos, por mês e por profissional, e nada além", (_, promessa) => {
    for (const parte of [/valor/, /atendimentos/, /mês/, /profissional/])
      expect(promessa).toMatch(parte);
    expect(promessa).not.toMatch(/produto|pr[êe]mio|b[ôo]nus|ranking|faturamento/i);
  });
});
