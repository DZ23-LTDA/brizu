import { describe, expect, it } from "vitest";

import {
  computeDayHours,
  diaTemExpediente,
  computeWeekHours,
  diasComHorarioInvalido,
  type BusinessHourRow,
} from "@/lib/agenda/expediente/business-hours";

// A grade da Agenda com o expediente que passa da meia-noite (F20): o dia mostra até 24:00 e o DIA SEGUINTE
// mostra a madrugada. Antes, 18:00 às 02:00 virava uma grade de 1 h.

const linha = (
  weekday: number,
  abre: string | null,
  fecha: string | null,
  closed = false,
): BusinessHourRow => ({
  weekday,
  opens_at: abre,
  closes_at: fecha,
  closed,
});
// 2026-12-21 é segunda-feira (weekday 1); 2026-12-22 terça (2); 2026-12-27 domingo (0)
const SEGUNDA = "2026-12-21";
const TERCA = "2026-12-22";

describe("grade do dia", () => {
  it("dia comum: da abertura ao fechamento (arredondado para a hora cheia)", () => {
    expect(computeDayHours([linha(1, "09:00", "19:00")], SEGUNDA)).toEqual({
      startHour: 9,
      endHour: 19,
    });
    expect(computeDayHours([linha(1, "08:30", "18:30")], SEGUNDA)).toEqual({
      startHour: 8,
      endHour: 19,
    });
    expect(computeDayHours([linha(1, "09:00", "00:00")], SEGUNDA)).toEqual({
      startHour: 9,
      endHour: 24,
    });
  });

  it("18:00 às 02:00: a segunda mostra de 18:00 até 24:00 (não 1 h) e a terça mostra a madrugada", () => {
    const rows = [linha(1, "18:00", "02:00")];
    expect(computeDayHours(rows, SEGUNDA)).toEqual({ startHour: 18, endHour: 24 });
    // a terça está fechada, mas a madrugada de segunda cai nela: 00:00 às 02:00
    expect(computeDayHours(rows, TERCA)).toEqual({ startHour: 0, endHour: 2 });
  });

  it("a terça aberta de dia mostra a madrugada da segunda e o próprio expediente", () => {
    const rows = [linha(1, "18:00", "02:30"), linha(2, "09:00", "19:00")];
    expect(computeDayHours(rows, TERCA)).toEqual({ startHour: 0, endHour: 19 });
  });

  it("o domingo que vira o dia deixa a madrugada para a segunda (volta da semana)", () => {
    const rows = [linha(0, "20:00", "03:00")];
    expect(computeDayHours(rows, "2026-12-27")).toEqual({ startHour: 20, endHour: 24 });
    expect(computeDayHours(rows, SEGUNDA)).toEqual({ startHour: 0, endHour: 3 });
  });

  it("abertura igual ao fechamento (inválido) cai na grade padrão, nunca numa grade de 1 h", () => {
    expect(computeDayHours([linha(1, "09:00", "09:00")], SEGUNDA)).toEqual({
      startHour: 9,
      endHour: 19,
    });
    expect(computeDayHours([linha(1, "14:00", "14:00")], SEGUNDA)).toEqual({
      startHour: 9,
      endHour: 19,
    });
  });

  it("dia fechado, sem linha ou data inválida: grade padrão", () => {
    expect(computeDayHours([linha(1, "09:00", "19:00", true)], SEGUNDA)).toEqual({
      startHour: 9,
      endHour: 19,
    });
    expect(computeDayHours([], SEGUNDA)).toEqual({ startHour: 9, endHour: 19 });
    expect(computeDayHours([linha(1, "10:00", "16:00")], "lixo")).toEqual({
      startHour: 9,
      endHour: 19,
    });
  });
});

describe("grade da semana", () => {
  it("é a união dos dias, com a madrugada de quem vira o dia", () => {
    const rows = [
      linha(1, "09:00", "19:00"),
      linha(5, "18:00", "02:00"),
      linha(6, "10:00", "22:00"),
    ];
    expect(computeWeekHours(rows, new Date())).toEqual({ startHour: 0, endHour: 24 });
  });
  it("sem virada: a menor abertura e o maior fechamento", () => {
    const rows = [linha(1, "09:00", "19:00"), linha(6, "10:00", "22:00")];
    expect(computeWeekHours(rows, new Date())).toEqual({ startHour: 9, endHour: 22 });
  });
  it("semana toda fechada ou inválida: grade padrão", () => {
    expect(
      computeWeekHours([linha(1, "09:00", "09:00"), linha(2, "09:00", "19:00", true)], new Date()),
    ).toEqual({
      startHour: 9,
      endHour: 19,
    });
  });
});

describe("dias para corrigir", () => {
  it("lista só os dias abertos com abertura igual ao fechamento", () => {
    const rows = [
      linha(3, "09:00", "09:00"),
      linha(1, "10:00", "10:00"),
      linha(2, "09:00", "09:00", true),
      linha(4, "18:00", "02:00"),
      linha(5, "00:00", "00:00"),
    ];
    expect(diasComHorarioInvalido(rows)).toEqual([1, 3]);
  });
});

describe("dia com expediente (o espelho do banco, F20 / migração 3035)", () => {
  it("abertura igual ao fechamento não tem expediente; 00:00 às 00:00, fechar depois da meia-noite e dia comum têm", () => {
    expect(diaTemExpediente(linha(3, "10:00", "10:00"))).toBe(false);
    expect(diaTemExpediente(linha(3, "10:00:00", "10:00:00"))).toBe(false);
    expect(diaTemExpediente(linha(3, "00:00", "00:00"))).toBe(true);
    expect(diaTemExpediente(linha(3, "18:00", "02:00"))).toBe(true);
    expect(diaTemExpediente(linha(3, "09:00", "19:00"))).toBe(true);
    expect(diaTemExpediente(linha(3, "09:00", "00:00"))).toBe(true);
    expect(diaTemExpediente(linha(3, "10:00", "10:00", true))).toBe(false);
    expect(diaTemExpediente(linha(3, null, "10:00"))).toBe(false);
  });
});
