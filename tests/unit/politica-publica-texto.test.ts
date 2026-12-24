import { describe, expect, it } from "vitest";
import { linhasDaPolitica, type PoliticaPublica } from "@/lib/loja/politica-publica";

const base: PoliticaPublica = {
  janelaGratuitaHoras: 24,
  janelaParcialHoras: 6,
  percentualParcial: 30,
  percentualFalta: 50,
};

// transcrição da regra do banco (politica_de_cancelamento_do_agendamento, com >= nas duas janelas) para
// provar que o texto não diverge dela em nenhuma faixa
function percentualDoBanco(p: PoliticaPublica, h: number): number {
  if (h >= p.janelaGratuitaHoras) return 0;
  if (h >= p.janelaParcialHoras) return p.percentualParcial;
  return p.percentualFalta;
}

describe("texto da política de cancelamento para o cliente", () => {
  it("política cheia: janela gratuita, faixa parcial com piso e falta, com os números da loja", () => {
    expect(linhasDaPolitica(base)).toEqual([
      "Cancele até 24 h antes do horário sem custo.",
      "Entre 6 h e 24 h antes do horário, a loja cobra 30% do valor do serviço.",
      "Com menos de 6 h, ou se faltar sem avisar, a loja cobra 50% do valor do serviço.",
    ]);
  });

  it("parcial 0%: a faixa do meio é grátis, então o sem custo vai até o piso (não até a janela gratuita)", () => {
    expect(
      linhasDaPolitica({
        janelaGratuitaHoras: 12,
        janelaParcialHoras: 2,
        percentualParcial: 0,
        percentualFalta: 50,
      }),
    ).toEqual([
      "Cancele até 2 h antes do horário sem custo.",
      "Com menos de 2 h, ou se faltar sem avisar, a loja cobra 50% do valor do serviço.",
    ]);
  });

  it("janela parcial maior ou igual à gratuita: a faixa parcial não existe no banco, não se mostra", () => {
    const l = linhasDaPolitica({ ...base, janelaParcialHoras: 24 });
    expect(l.some((x) => x.includes("30%"))).toBe(false);
    expect(l).toEqual([
      "Cancele até 24 h antes do horário sem custo.",
      "Com menos de 24 h, ou se faltar sem avisar, a loja cobra 50% do valor do serviço.",
    ]);
  });

  it("janela parcial zero: o parcial vale até o horário e a falta é só a falta sem avisar", () => {
    expect(linhasDaPolitica({ ...base, janelaParcialHoras: 0 })).toEqual([
      "Cancele até 24 h antes do horário sem custo.",
      "Com menos de 24 h de antecedência, a loja cobra 30% do valor do serviço.",
      "Se faltar sem avisar, a loja cobra 50% do valor do serviço.",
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
    ).toEqual(["Se faltar sem avisar, a loja cobra 100% do valor do serviço."]);
  });

  it("nenhuma cobrança possível: nada a mostrar, mesmo com janela gratuita", () => {
    expect(linhasDaPolitica({ ...base, percentualParcial: 0, percentualFalta: 0 })).toEqual([]);
  });

  it("nenhuma frase promete cobrança onde o banco isenta (varre faixas e horas)", () => {
    const janelas = [0, 2, 6, 12, 24];
    for (const g of janelas) {
      for (const pw of janelas) {
        for (const pp of [0, 30]) {
          for (const nf of [0, 50]) {
            const p: PoliticaPublica = {
              janelaGratuitaHoras: g,
              janelaParcialHoras: pw,
              percentualParcial: pp,
              percentualFalta: nf,
            };
            const texto = linhasDaPolitica(p).join(" ");
            // "sem custo até X h": nenhuma hora a partir de X é cobrada pelo banco
            const sem = /sem custo/.test(texto) ? Number(/até (\d+) h/.exec(texto)![1]) : null;
            if (sem !== null) {
              for (let h = sem; h <= 30; h++) expect(percentualDoBanco(p, h)).toBe(0);
            }
            // a falta citada tem de ser a que o banco cobra logo abaixo do piso
            if (nf > 0 && Math.min(pw, g) > 0) {
              expect(percentualDoBanco(p, Math.min(pw, g) - 1)).toBe(nf);
            }
          }
        }
      }
    }
  });
});
