import { describe, expect, it } from "vitest";
import { minutosDoHorario, primeiroHorarioLivre } from "@/lib/agenda/primeiro-horario-livre";

const h = (hhmm: string) => minutosDoHorario(hhmm)!;

describe("primeiroHorarioLivre (PH-15)", () => {
  it("começa na abertura exata, não na hora cheia de baixo", () => {
    expect(primeiroHorarioLivre({ abre: "08:30", fecha: "18:00", ocupados: [] })).toBe(h("08:30"));
    expect(primeiroHorarioLivre({ abre: "09:00:00", fecha: "18:00:00", ocupados: [] })).toBe(
      h("09:00"),
    );
  });

  it("nunca antes da abertura, mesmo que o ponto de partida seja anterior", () => {
    expect(
      primeiroHorarioLivre({
        abre: "09:00",
        fecha: "18:00",
        ocupados: [],
        aPartirDeMin: h("07:30"),
      }),
    ).toBe(h("09:00"));
  });

  it("hoje: o próximo passo da grade depois de agora, a partir da abertura", () => {
    expect(
      primeiroHorarioLivre({
        abre: "08:30",
        fecha: "18:00",
        ocupados: [],
        aPartirDeMin: h("10:05"),
      }),
    ).toBe(h("10:15"));
    expect(
      primeiroHorarioLivre({
        abre: "08:30",
        fecha: "18:00",
        ocupados: [],
        aPartirDeMin: h("10:30"),
      }),
    ).toBe(h("10:30"));
  });

  it("pula atendimentos do profissional e o intervalo", () => {
    expect(
      primeiroHorarioLivre({
        abre: "09:00",
        fecha: "18:00",
        ocupados: [{ inicioMin: h("09:00"), fimMin: h("10:00") }],
        intervalo: null,
      }),
    ).toBe(h("10:00"));
    expect(
      primeiroHorarioLivre({
        abre: "12:00",
        fecha: "18:00",
        intervalo: { inicio: "12:00", fim: "13:00" },
        ocupados: [],
      }),
    ).toBe(h("13:00"));
  });

  it("sem horário: passou do fechamento, expediente cheio ou sem expediente", () => {
    expect(
      primeiroHorarioLivre({
        abre: "09:00",
        fecha: "18:00",
        ocupados: [],
        aPartirDeMin: h("18:00"),
      }),
    ).toBeNull();
    expect(
      primeiroHorarioLivre({
        abre: "09:00",
        fecha: "10:00",
        ocupados: [{ inicioMin: h("09:00"), fimMin: h("10:00") }],
      }),
    ).toBeNull();
    expect(primeiroHorarioLivre({ abre: null, fecha: "18:00", ocupados: [] })).toBeNull();
  });

  it("fechamento à meia-noite vale o fim do dia", () => {
    expect(
      primeiroHorarioLivre({
        abre: "20:00",
        fecha: "00:00",
        ocupados: [],
        aPartirDeMin: h("23:40"),
      }),
    ).toBe(h("23:45"));
    expect(
      primeiroHorarioLivre({
        abre: "20:00",
        fecha: "00:00",
        ocupados: [],
        aPartirDeMin: h("23:50"),
      }),
    ).toBeNull();
  });

  it("expediente que passa da meia-noite (18:00 às 02:00): hoje vai da abertura até 24:00 (F20)", () => {
    expect(primeiroHorarioLivre({ abre: "18:00", fecha: "02:00", ocupados: [] })).toBe(h("18:00"));
    expect(
      primeiroHorarioLivre({
        abre: "18:00",
        fecha: "02:00",
        ocupados: [],
        aPartirDeMin: h("23:50"),
      }),
    ).toBeNull();
  });

  it("abertura igual ao fechamento (inválido) não sugere horário", () => {
    expect(primeiroHorarioLivre({ abre: "09:00", fecha: "09:00", ocupados: [] })).toBeNull();
  });
});
