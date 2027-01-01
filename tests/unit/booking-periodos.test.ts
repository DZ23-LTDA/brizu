import { describe, expect, it } from "vitest";

import { periodoDoHorario, porPeriodo } from "@/components/booking-wizard/periodos";
import type { Slot } from "@/lib/slots";

const slot = (label: string): Slot => ({
  start: new Date(0),
  end: new Date(0),
  iso: `2026-11-27T${label}:00-03:00`,
  label,
});

describe("período do horário na etapa 4 do agendamento", () => {
  it.each([
    ["00:00", "Noite"],
    ["00:30", "Noite"],
    ["05:59", "Noite"],
    ["06:00", "Manhã"],
    ["11:59", "Manhã"],
    ["12:00", "Tarde"],
    ["17:59", "Tarde"],
    ["18:00", "Noite"],
    ["23:30", "Noite"],
    ["09:15", "Manhã"],
  ])("%s é %s", (rotulo, esperado) => {
    expect(periodoDoHorario(rotulo)).toBe(esperado);
  });

  it("rótulo fora do formato não ganha período inventado", () => {
    expect(periodoDoHorario("1 PM")).toBeNull();
    expect(periodoDoHorario("25:00")).toBeNull();
    expect(periodoDoHorario("12:99")).toBeNull();
    expect(periodoDoHorario("12:00-extra")).toBeNull();
    expect(periodoDoHorario("1:2")).toBeNull();
    expect(periodoDoHorario("1:02")).toBeNull();
    expect(periodoDoHorario("9:15")).toBeNull();
    expect(periodoDoHorario(" 09:15")).toBeNull();
    expect(periodoDoHorario("09:15 ")).toBeNull();
    expect(periodoDoHorario(" 09:15 ")).toBeNull();
  });

  it("agrupa na ordem Manhã, Tarde, Noite e omite grupos vazios", () => {
    const grupos = porPeriodo([slot("19:00"), slot("09:00"), slot("00:30"), slot("10:00")]);
    expect(grupos.map((g) => g.periodo)).toEqual(["Manhã", "Noite"]);
    expect(grupos[0].itens.map((s) => s.label)).toEqual(["09:00", "10:00"]);
    expect(grupos[1].itens.map((s) => s.label)).toEqual(["19:00", "00:30"]);
  });
});
