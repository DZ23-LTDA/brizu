import { describe, expect, it } from "vitest";

import { descreverDeslocamentos, piorJanela, type Deslocamento } from "../support/deslocamentos";

const caixa = { x: 0, y: 100, largura: 390, altura: 40 };
const d = (valor: number, instante: number, entradaRecente = false): Deslocamento => ({
  valor,
  instante,
  entradaRecente,
  fontes: [{ seletor: "main > p", texto: "Rua", antes: caixa, depois: { ...caixa, y: 144 } }],
});

describe("e2e cls-paginas: a soma do CLS pela pior janela", () => {
  it("sem deslocamento, CLS 0 e ninguém na lista", () => {
    expect(piorJanela([])).toEqual({ cls: 0, deslocamentos: [] });
  });

  it("deslocamentos a menos de 1 s um do outro somam na mesma janela", () => {
    const r = piorJanela([d(0.02, 100), d(0.019, 900)]);
    expect(r.cls).toBeCloseTo(0.039, 6);
    expect(r.deslocamentos).toHaveLength(2);
  });

  it("1 s ou mais de intervalo abre outra janela, e vale a pior", () => {
    const r = piorJanela([d(0.02, 100), d(0.03, 1_100)]);
    expect(r.cls).toBeCloseTo(0.03, 6);
    expect(r.deslocamentos.map((x) => x.instante)).toEqual([1_100]);
  });

  it("a janela fecha aos 5 s, mesmo com deslocamentos seguidos", () => {
    const seguidos = [0, 900, 1_800, 2_700, 3_600, 4_500, 5_400].map((t) => d(0.01, t));
    const r = piorJanela(seguidos);
    // os seis primeiros (até 4,5 s) somam 0,06; o de 5,4 s abre outra janela
    expect(r.cls).toBeCloseTo(0.06, 6);
    expect(r.deslocamentos).toHaveLength(6);
  });

  it("deslocamento logo depois de um toque ou tecla não conta", () => {
    expect(piorJanela([d(0.5, 100, true), d(0.004, 300)]).cls).toBeCloseTo(0.004, 6);
  });

  it("a ordem de chegada não importa: soma pelo instante", () => {
    expect(piorJanela([d(0.01, 900), d(0.02, 100)]).cls).toBeCloseTo(0.03, 6);
  });

  it("a lista diz o valor, o instante, o nó, o texto e os retângulos", () => {
    const texto = descreverDeslocamentos([d(0.039, 3_012.4)]);
    expect(texto).toContain("0.0390 aos 3012 ms");
    expect(texto).toContain('main > p "Rua": 0,100 390x40 -> 0,144 390x40');
    expect(descreverDeslocamentos([{ ...d(0.01, 1), fontes: [] }])).toContain(
      "o navegador não disse o nó",
    );
  });
});
