import { describe, expect, it } from "vitest";
import {
  LINHA_DO_SINAL,
  duracaoPorExtenso,
  linhasDaPolitica,
  type PoliticaPublica,
} from "@/lib/loja/politica-publica";

const base: PoliticaPublica = {
  janelaGratuitaHoras: 24,
  janelaParcialHoras: 6,
  percentualParcial: 30,
  percentualFalta: 50,
};

describe("duração por extenso", () => {
  it("horas no singular e no plural; múltiplos de 24 viram dias", () => {
    expect(duracaoPorExtenso(1)).toBe("1 hora");
    expect(duracaoPorExtenso(2)).toBe("2 horas");
    expect(duracaoPorExtenso(23)).toBe("23 horas");
    expect(duracaoPorExtenso(24)).toBe("1 dia");
    expect(duracaoPorExtenso(48)).toBe("2 dias");
    expect(duracaoPorExtenso(36)).toBe("36 horas");
    expect(duracaoPorExtenso(72)).toBe("3 dias");
  });
});

describe("texto da política de cancelamento para o cliente", () => {
  it("política cheia: janela gratuita, faixa parcial com piso e falta, com os números do estabelecimento", () => {
    expect(linhasDaPolitica(base)).toEqual([
      "Cancele até 1 dia antes do horário sem custo.",
      "Entre 6 horas e 1 dia antes do horário, o estabelecimento cobra 30% do valor do serviço.",
      "Com menos de 6 horas, ou se faltar sem avisar, o estabelecimento cobra 50% do valor do serviço.",
    ]);
  });

  it("singular e plural nas frases", () => {
    expect(
      linhasDaPolitica({
        janelaGratuitaHoras: 2,
        janelaParcialHoras: 1,
        percentualParcial: 20,
        percentualFalta: 40,
      }),
    ).toEqual([
      "Cancele até 2 horas antes do horário sem custo.",
      "Entre 1 hora e 2 horas antes do horário, o estabelecimento cobra 20% do valor do serviço.",
      "Com menos de 1 hora, ou se faltar sem avisar, o estabelecimento cobra 40% do valor do serviço.",
    ]);
  });

  it("100% é 'o valor do serviço', nunca '100% do valor'", () => {
    const l = linhasDaPolitica({ ...base, percentualFalta: 100, percentualParcial: 100 });
    expect(l.join(" ")).not.toContain("100%");
    expect(l[1]).toContain("cobra o valor do serviço.");
    expect(l[2]).toContain("cobra o valor do serviço.");
  });

  it("parcial 0%: a faixa do meio é grátis, então o sem custo vai até o piso", () => {
    expect(
      linhasDaPolitica({
        janelaGratuitaHoras: 12,
        janelaParcialHoras: 2,
        percentualParcial: 0,
        percentualFalta: 50,
      }),
    ).toEqual([
      "Cancele até 2 horas antes do horário sem custo.",
      "Com menos de 2 horas, ou se faltar sem avisar, o estabelecimento cobra 50% do valor do serviço.",
    ]);
  });

  it("janela parcial maior ou igual à gratuita: a faixa parcial não existe no banco, não se mostra", () => {
    const l = linhasDaPolitica({ ...base, janelaParcialHoras: 24 });
    expect(l.some((x) => x.includes("30%"))).toBe(false);
    expect(l).toEqual([
      "Cancele até 1 dia antes do horário sem custo.",
      "Com menos de 1 dia, ou se faltar sem avisar, o estabelecimento cobra 50% do valor do serviço.",
    ]);
  });

  it("janela parcial zero: o parcial vale até o horário e a falta é só a falta sem avisar", () => {
    expect(linhasDaPolitica({ ...base, janelaParcialHoras: 0 })).toEqual([
      "Cancele até 1 dia antes do horário sem custo.",
      "Com menos de 1 dia de antecedência, o estabelecimento cobra 30% do valor do serviço.",
      "Se faltar sem avisar, o estabelecimento cobra 50% do valor do serviço.",
    ]);
  });

  it("só falta, sem janela gratuita: só a frase da falta", () => {
    expect(
      linhasDaPolitica({
        janelaGratuitaHoras: 0,
        janelaParcialHoras: 0,
        percentualParcial: 0,
        percentualFalta: 100,
      }),
    ).toEqual(["Se faltar sem avisar, o estabelecimento cobra o valor do serviço."]);
  });

  it("nenhuma cobrança possível: nada a mostrar, mesmo com janela gratuita", () => {
    expect(linhasDaPolitica({ ...base, percentualParcial: 0, percentualFalta: 0 })).toEqual([]);
  });

  it("nenhuma frase diz 'loja' (o Brizu atende vários ramos)", () => {
    const todas = [
      ...linhasDaPolitica(base, { pedeSinal: true }),
      ...linhasDaPolitica({ ...base, janelaParcialHoras: 0 }),
    ].join(" ");
    expect(todas.toLowerCase()).not.toContain("loja");
  });
});

describe("sinal", () => {
  it("só quando o estabelecimento pede sinal: frase neutra, sem afirmar devolução nem retenção", () => {
    expect(linhasDaPolitica(base, { pedeSinal: false })).not.toContain(LINHA_DO_SINAL);
    expect(linhasDaPolitica(base, { pedeSinal: true }).at(-1)).toBe(
      "Sobre o sinal pago, combine a devolução com o estabelecimento.",
    );
    expect(LINHA_DO_SINAL).not.toMatch(/devolvid|reembols|retid|perde/i);
  });

  it("sem política de cancelamento mas com sinal: só a frase do sinal", () => {
    expect(linhasDaPolitica(null, { pedeSinal: true })).toEqual([LINHA_DO_SINAL]);
    expect(linhasDaPolitica(null)).toEqual([]);
  });
});
