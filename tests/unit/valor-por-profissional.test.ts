/**
 * Preço e duração por profissional, "a partir de" e "a combinar" (F1 da onda 3, migração
 * 20261124003200): a mesma conta do banco (o próprio, senão o do serviço) em toda leitura do app.
 */
import { describe, expect, it } from "vitest";
import {
  precoVariaPorProfissional,
  servicoComValor,
  type PrecoPublico,
} from "@/lib/agenda/precos-publicos";
import { precoDoAtendimento, textoDoPreco, valorEfetivo } from "@/lib/agenda/valor-do-servico";
import { lerValorDigitado, mensagemDoValorFinal } from "@/lib/agenda/valor-final";
import { lerDigitados, paraDigitar } from "@/lib/loja/valores-proprios";
import { serviceSchema } from "@/lib/comum/validation";
import { servicosDaLoja } from "@/lib/loja/vitrine-loja";
import { buildGroundedServiceCatalogReply } from "@/lib/sofia/sofia-grounding";
import type { Service } from "@/integrations/supabase/types-helpers";

const semNbsp = (t: string) => t.replace(/\u00a0/g, " ");

describe("valor efetivo", () => {
  it("o próprio vale quando existe; vazio usa o do serviço; zero é valor", () => {
    const servico = { price: 50, duration_minutes: 30 };
    expect(valorEfetivo(servico, null)).toEqual({ price: 50, duration_minutes: 30 });
    expect(valorEfetivo(servico, { price: 90, duration_minutes: null })).toEqual({
      price: 90,
      duration_minutes: 30,
    });
    expect(valorEfetivo(servico, { price: 0, duration_minutes: 20 })).toEqual({
      price: 0,
      duration_minutes: 20,
    });
  });

  it("o texto segue o tipo do preço", () => {
    expect(semNbsp(textoDoPreco(50, "fixo"))).toBe("R$ 50,00");
    expect(semNbsp(textoDoPreco(80, "a_partir_de"))).toBe("a partir de R$ 80,00");
    expect(textoDoPreco(0, "a_combinar")).toBe("a combinar");
  });
});

describe("página pública", () => {
  const servico = (mais: Partial<Service> = {}) =>
    ({ id: "s", name: "Corte", price: 50, duration_minutes: 30, ...mais }) as Service;
  const linha = (professional_id: string, mais: Partial<PrecoPublico> = {}): PrecoPublico => ({
    service_id: "s",
    professional_id,
    price: 50,
    duration_minutes: 30,
    preco_tipo: "fixo",
    ...mais,
  });
  const precos = [linha("junior"), linha("senior", { price: 90, duration_minutes: 45 })];

  it("sem profissional, anuncia o menor preço e a faixa de duração", () => {
    const v = servicoComValor(servico(), precos, null);
    expect(semNbsp(v.precoEmTexto)).toBe("a partir de R$ 50,00");
    expect(v.duracaoEmTexto).toBe("30 a 45 min");
  });

  it("com profissional, o valor dele", () => {
    const v = servicoComValor(servico(), precos, "senior");
    expect([v.price, v.duration_minutes]).toEqual([90, 45]);
    expect(semNbsp(v.precoEmTexto)).toBe("R$ 90,00");
    expect(v.duracaoEmTexto).toBe("45 min");
  });

  it("todos iguais: o preço simples, sem faixa", () => {
    const iguais = [linha("a"), linha("b")];
    expect(semNbsp(servicoComValor(servico(), iguais, null).precoEmTexto)).toBe("R$ 50,00");
    expect(precoVariaPorProfissional(iguais, "s")).toBe(false);
    expect(precoVariaPorProfissional(precos, "s")).toBe(true);
  });

  it("a combinar não mostra número", () => {
    const combinar = [linha("a", { price: 0, preco_tipo: "a_combinar" })];
    expect(servicoComValor(servico({ price: 0 }), combinar, null).precoEmTexto).toBe("a combinar");
  });
});

describe("valor digitado pela equipe", () => {
  it.each([
    ["150", 150],
    ["150,5", 150.5],
    ["1.250,50", 1250.5],
    ["1250.50", 1250.5],
    ["1.250", 1250],
    ["R$ 80,00", 80],
    ["0", 0],
  ])("%s vira %s", (texto, valor) => expect(lerValorDigitado(texto)).toBe(valor));

  it.each(["", "abc", "-5", "1,234", "1.25,00", "1e3"])("%s é recusado", (texto) =>
    expect(lerValorDigitado(texto)).toBeNull(),
  );

  it("a recusa diz o valor anunciado", () => {
    expect(semNbsp(mensagemDoValorFinal("ABAIXO_DO_ANUNCIADO", 80))).toContain("R$ 80,00");
    expect(mensagemDoValorFinal("NAO_ENCONTRADO", null)).toMatch(/não encontrado/);
    expect(mensagemDoValorFinal("DADOS_INVALIDOS", null)).toContain("até R$ 999.999,99");
  });
});

describe("valores próprios no cadastro do profissional", () => {
  it("em branco é o do serviço; ida e volta não muda o valor", () => {
    expect(lerDigitados({ preco: " ", duracao: "" })).toEqual({
      ok: true,
      valor: { price: null, duration_minutes: null },
    });
    const valor = { price: 1250.5, duration_minutes: 45 };
    expect(lerDigitados(paraDigitar(valor))).toEqual({ ok: true, valor });
  });

  it.each([
    { preco: "caro", duracao: "" },
    { preco: "-50,00", duracao: "" },
    { preco: "1000000", duracao: "" },
    { preco: "", duracao: "4" },
    { preco: "", duracao: "481" },
    { preco: "", duracao: "30,5" },
  ])("%o é recusado", (v) => expect(lerDigitados(v).ok).toBe(false));
});

it("a Sofia diz quando o preço é a partir de, a combinar ou varia", () => {
  const texto = semNbsp(
    buildGroundedServiceCatalogReply([
      { name: "Corte", price: 80, preco_tipo: "fixo", precos: [40, 80] },
      { name: "Coloração", price: 80, preco_tipo: "a_partir_de" },
      { name: "Projeto", price: 0, preco_tipo: "a_combinar" },
    ]),
  );
  expect(texto).toContain("Corte (a partir de R$ 40, conforme o profissional)");
  expect(texto).toContain("Coloração (a partir de R$ 80)");
  expect(texto).toContain("Projeto (valor a combinar)");
});

describe("onde o preço aparece depois de marcado ou na vitrine", () => {
  it("atendimento sem valor final mostra o que foi anunciado, nunca R$ 0,00", () => {
    expect(precoDoAtendimento({ price: 0, preco_a_confirmar: true })).toBe("a combinar");
    expect(semNbsp(precoDoAtendimento({ price: 80, preco_a_confirmar: true }))).toBe(
      "a partir de R$ 80,00",
    );
    expect(semNbsp(precoDoAtendimento({ price: 150, preco_a_confirmar: false }))).toBe("R$ 150,00");
  });

  it("vitrine da loja", () => {
    const [fixo, partir, combinar] = servicosDaLoja([
      { nome: "Corte", valor_centavos: 5000 },
      { nome: "Coloração", valor_centavos: 8000, preco_tipo: "a_partir_de" },
      { nome: "Projeto", valor_centavos: 0, preco_tipo: "a_combinar" },
    ]).map((s) => semNbsp(s.preco ?? ""));
    expect([fixo, partir, combinar]).toEqual(["R$ 50,00", "a partir de R$ 80,00", "a combinar"]);
  });
});

it("serviço 'a partir de' exige o menor preço; 'a combinar' não tem preço", () => {
  const servico = {
    name: "Corte",
    price: 0,
    duration_minutes: 30,
    active: true,
    public_visible: true,
  };
  expect(serviceSchema.safeParse({ ...servico, preco_tipo: "a_partir_de" }).success).toBe(false);
  expect(serviceSchema.safeParse({ ...servico, preco_tipo: "a_combinar" }).success).toBe(true);
});
