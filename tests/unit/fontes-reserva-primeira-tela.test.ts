import { describe, expect, it } from "vitest";

import {
  FOLGA_MINIMA,
  blocosDaPrimeiraTela,
  registroDaFolga,
  type Bloco,
} from "../support/fontes-reserva";

const bloco = (chave: string, y: number, altura = 20): Bloco => ({
  chave,
  texto: chave,
  y,
  altura,
});

describe("e2e fontes-reserva: blocos da primeira tela", () => {
  it("conta o bloco que a reserva mostrava na primeira tela e a marca empurrou para baixo", () => {
    const marca = [bloco("P:fica", 100), bloco("P:empurrado", 920)];
    const reserva = [bloco("P:fica", 100), bloco("P:empurrado", 850)];
    expect(blocosDaPrimeiraTela(marca, reserva, 900).map((b) => b.chave)).toEqual([
      "P:fica",
      "P:empurrado",
    ]);
  });

  it("conta o bloco que só a marca mostra na primeira tela", () => {
    const marca = [bloco("P:subiu", 880)];
    const reserva = [bloco("P:subiu", 940)];
    expect(blocosDaPrimeiraTela(marca, reserva, 900)).toHaveLength(1);
  });

  it("deixa de fora o bloco abaixo da primeira tela nas duas aberturas", () => {
    const marca = [bloco("P:em cima", 10), bloco("P:longe", 1500)];
    const reserva = [bloco("P:em cima", 10), bloco("P:longe", 1480)];
    expect(blocosDaPrimeiraTela(marca, reserva, 900).map((b) => b.chave)).toEqual(["P:em cima"]);
  });

  it("recusa parear aberturas com quantidades diferentes de blocos", () => {
    expect(() =>
      blocosDaPrimeiraTela([bloco("P:a", 10), bloco("P:b", 20)], [bloco("P:a", 10)], 900),
    ).toThrow("as duas aberturas têm 2 e 1 blocos");
  });

  it("recusa parear aberturas com os blocos em outra ordem", () => {
    expect(() =>
      blocosDaPrimeiraTela(
        [bloco("P:a", 10), bloco("P:b", 20)],
        [bloco("P:b", 20), bloco("P:a", 10)],
        900,
      ),
    ).toThrow("o bloco 0 difere entre as aberturas (P:a x P:b)");
  });

  it("pareia pela ordem: cada bloco leva a medida da reserva do mesmo índice", () => {
    const marca = [bloco("H1:título", 50, 40), bloco("P:texto", 120)];
    const reserva = [bloco("H1:título", 52, 44), bloco("P:texto", 126)];
    const [titulo, texto] = blocosDaPrimeiraTela(marca, reserva, 900);
    expect(titulo!.reserva).toEqual(reserva[0]);
    expect(texto!.reserva).toEqual(reserva[1]);
  });
});

describe("e2e fontes-reserva: registro da folga do h1", () => {
  const h1 = (folga: number) => ({
    quebras: "27,51",
    textos: ["O preço de um atendimento.", "O retorno de uma agenda", "cheia."],
    linhas: 3,
    coluna: 698.4,
    folga,
  });

  it("diz as linhas, a coluna e até quanto ela varia sem mudar a quebra", () => {
    expect(registroDaFolga("marca", h1(0.045))).toBe(
      "marca: 3 linhas numa coluna de 698.4 px, quebra igual com a coluna ±4.5%",
    );
  });

  it("avisa abaixo de 3%, e no teto da busca diz 10% ou mais", () => {
    expect(registroDaFolga("reserva", h1(0.02))).toMatch(/±2\.0% \(ABAIXO DE 3\.0%\)$/);
    expect(registroDaFolga("reserva", h1(FOLGA_MINIMA))).not.toMatch(/ABAIXO/);
    expect(registroDaFolga("marca", h1(0.1))).toMatch(/±10% ou mais$/);
  });
});
