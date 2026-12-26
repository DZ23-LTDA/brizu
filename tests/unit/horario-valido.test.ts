import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  horarioDoDiaValido,
  minutosDoHorario,
  situacaoDoDia,
  viraODia,
  type HorarioDoDia,
} from "@/lib/agenda/expediente/horario-valido";

// A regra única do horário de funcionamento (F20). O banco diz o mesmo no CHECK
// business_hours_duracao_check (20261124003030): os casos de tests/sql/horario-do-dia.sql são lidos aqui.

const dia = (abre: string | null, fecha: string | null, closed = false): HorarioDoDia => ({
  closed,
  opens_at: abre,
  closes_at: fecha,
});

describe("situação do dia", () => {
  it("fecha depois de abre: o mesmo dia", () => {
    expect(situacaoDoDia(dia("09:00", "19:00"))).toEqual({
      tipo: "mesmo_dia",
      abreMin: 540,
      fechaMin: 1140,
    });
  });
  it("fecha antes de abre: termina no dia seguinte", () => {
    expect(situacaoDoDia(dia("18:00", "02:00"))).toEqual({
      tipo: "vira_o_dia",
      abreMin: 1080,
      fechaMin: 120,
    });
    expect(viraODia(dia("18:00", "02:00"))).toBe(true);
    expect(viraODia(dia("09:00", "19:00"))).toBe(false);
  });
  it("00:00 de fechamento é a meia-noite; 00:00 às 00:00 é o dia inteiro", () => {
    expect(situacaoDoDia(dia("09:00", "00:00"))).toEqual({
      tipo: "mesmo_dia",
      abreMin: 540,
      fechaMin: 1440,
    });
    expect(situacaoDoDia(dia("00:00", "00:00"))).toEqual({
      tipo: "mesmo_dia",
      abreMin: 0,
      fechaMin: 1440,
    });
  });
  it("abertura igual ao fechamento (fora 00:00) é duração zero", () => {
    expect(situacaoDoDia(dia("09:00", "09:00")).tipo).toBe("duracao_zero");
    expect(situacaoDoDia(dia("09:00:00", "09:00:00")).tipo).toBe("duracao_zero");
  });
  it("fechado, sem loja ou sem uma das horas não passa pela regra", () => {
    expect(situacaoDoDia(dia("09:00", "09:00", true)).tipo).toBe("fechado");
    expect(situacaoDoDia(null).tipo).toBe("fechado");
    expect(situacaoDoDia(dia(null, "18:00")).tipo).toBe("incompleto");
    expect(situacaoDoDia(dia("09:00", null)).tipo).toBe("incompleto");
    expect(situacaoDoDia(dia("9h", "18:00")).tipo).toBe("incompleto");
  });
  it("lê HH:MM e HH:MM:SS", () => {
    expect(minutosDoHorario("08:30")).toBe(510);
    expect(minutosDoHorario("08:30:00")).toBe(510);
    expect(minutosDoHorario("24:00")).toBeNull();
    expect(minutosDoHorario("")).toBeNull();
    expect(minutosDoHorario(null)).toBeNull();
  });
});

describe("paridade com o banco (tests/sql/horario-do-dia.sql)", () => {
  const sql = readFileSync("tests/sql/horario-do-dia.sql", "utf8");
  const casos = [
    ...sql.matchAll(/^-- caso: (\d\d:\d\d)\|(\d\d:\d\d)\|(true|false)\|(valido|invalido)$/gm),
  ];

  it("o arquivo do banco traz os casos", () => {
    expect(casos.length).toBeGreaterThanOrEqual(8);
  });

  it.each(
    casos.map((c) => [c[0].slice(9), c[1], c[2], c[3] === "true", c[4] === "valido"] as const),
  )("%s", (_texto, abre, fecha, fechado, valido) => {
    expect(horarioDoDiaValido(dia(abre, fecha, fechado))).toBe(valido);
  });
});
