import { describe, expect, it } from "vitest";
import { faixaDoIntervalo, posicaoDoAgora } from "@/components/agenda/grade-dia";

/**
 * Linha "agora" e faixa do intervalo na grade do Dia, no relógio da loja
 * (America/Sao_Paulo, UTC-3): 24 px por slot de 15 min = 96 px por hora.
 */
describe("linha da hora atual", () => {
  it("13:30 na loja, grade a partir das 9h: 4h30 abaixo do topo", () => {
    const agora = new Date("2026-12-01T16:30:00Z"); // 13:30 em São Paulo
    expect(posicaoDoAgora(agora, "2026-12-01", 9, 19, "America/Sao_Paulo")).toBe(4.5 * 96);
  });

  it("usa o dia da LOJA: 22h em São Paulo já é o dia seguinte em UTC", () => {
    const agora = new Date("2026-12-02T01:00:00Z"); // 22:00 de 01/12 na loja
    expect(posicaoDoAgora(agora, "2026-12-01", 9, 23, "America/Sao_Paulo")).toBe(13 * 96);
    expect(posicaoDoAgora(agora, "2026-12-02", 9, 23, "America/Sao_Paulo")).toBeNull();
  });

  it("na loja de Manaus: 23:30 lá ainda é o dia 1, embora Brasília já esteja no dia 2", () => {
    const agora = new Date("2026-12-02T03:30:00Z");
    expect(posicaoDoAgora(agora, "2026-12-01", 9, 24, "America/Manaus")).toBe(14.5 * 96);
    expect(posicaoDoAgora(agora, "2026-12-02", 0, 24, "America/Manaus")).toBeNull();
  });

  it("outro dia ou fora do horário da grade: sem linha", () => {
    const agora = new Date("2026-12-01T16:30:00Z");
    expect(posicaoDoAgora(agora, "2026-11-30", 9, 19, "America/Sao_Paulo")).toBeNull();
    expect(posicaoDoAgora(agora, "2026-12-01", 14, 19, "America/Sao_Paulo")).toBeNull(); // antes da abertura
    expect(posicaoDoAgora(agora, "2026-12-01", 8, 12, "America/Sao_Paulo")).toBeNull(); // depois do fechamento
    expect(posicaoDoAgora(agora, "lixo", 9, 19, "America/Sao_Paulo")).toBeNull();
  });
});

describe("faixa do intervalo (almoço)", () => {
  it("12:00 a 13:00 com a grade das 9h: 3h abaixo, 1h de altura", () => {
    expect(
      faixaDoIntervalo(
        { inicio: "12:00:00", fim: "13:00:00" },
        "2026-12-01",
        9,
        19,
        "America/Sao_Paulo",
      ),
    ).toEqual({
      top: 3 * 96,
      height: 96,
    });
  });

  it("na loja de Manaus o almoço fica na mesma altura (hora de lá)", () => {
    const almoco = { inicio: "12:00:00", fim: "13:00:00" };
    expect(faixaDoIntervalo(almoco, "2026-12-01", 9, 19, "America/Manaus")).toEqual({
      top: 3 * 96,
      height: 96,
    });
  });

  it("corta no limite da grade e some se ficar fora", () => {
    expect(
      faixaDoIntervalo({ inicio: "08:00", fim: "10:00" }, "2026-12-01", 9, 19, "America/Sao_Paulo"),
    ).toEqual({
      top: 0,
      height: 96,
    });
    expect(
      faixaDoIntervalo({ inicio: "20:00", fim: "21:00" }, "2026-12-01", 9, 19, "America/Sao_Paulo"),
    ).toBeNull();
  });

  it("sem intervalo, horário inválido ou fim antes do início: sem faixa", () => {
    expect(faixaDoIntervalo(null, "2026-12-01", 9, 19, "America/Sao_Paulo")).toBeNull();
    expect(
      faixaDoIntervalo({ inicio: "x", fim: "13:00" }, "2026-12-01", 9, 19, "America/Sao_Paulo"),
    ).toBeNull();
    expect(
      faixaDoIntervalo({ inicio: "13:00", fim: "12:00" }, "2026-12-01", 9, 19, "America/Sao_Paulo"),
    ).toBeNull();
    expect(
      faixaDoIntervalo({ inicio: "99:99", fim: "13:00" }, "2026-12-01", 9, 19, "America/Sao_Paulo"),
    ).toBeNull();
    expect(
      faixaDoIntervalo({ inicio: "12:00", fim: "24:61" }, "2026-12-01", 9, 19, "America/Sao_Paulo"),
    ).toBeNull();
  });
});
