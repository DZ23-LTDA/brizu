import { describe, expect, it } from "vitest";

import { montarLinhasDeHorario } from "@/lib/loja/horarios-do-marketplace";

// O importador do marketplace passa pela regra única do horário (F20): ignora só o dia de abertura igual ao
// fechamento e conta no resumo; o resto da importação segue.

describe("horários importados do marketplace", () => {
  it("dia comum, dia que passa da meia-noite e dia fechado entram", () => {
    const { rows, erros } = montarLinhasDeHorario("loja-1", [
      { weekday: 1, opens_at: "09:00", closes_at: "19:00" },
      { weekday: "5", opens_at: "18:00", closes_at: "02:00" },
      { weekday: 0, closed: true, opens_at: "09:00", closes_at: "09:00" },
    ]);
    expect(erros).toEqual([]);
    expect(rows).toEqual([
      { shop_id: "loja-1", weekday: 1, opens_at: "09:00", closes_at: "19:00", closed: false },
      { shop_id: "loja-1", weekday: 5, opens_at: "18:00", closes_at: "02:00", closed: false },
      { shop_id: "loja-1", weekday: 0, opens_at: null, closes_at: null, closed: true },
    ]);
  });

  it("abertura igual ao fechamento é ignorada e contada; os outros dias seguem", () => {
    const { rows, erros } = montarLinhasDeHorario("loja-1", [
      { weekday: 2, opens_at: "10:00", closes_at: "10:00" },
      { weekday: 3, opens_at: "09:00", closes_at: "18:00" },
      { weekday: 4, opens_at: "00:00", closes_at: "00:00" },
    ]);
    expect(rows.map((r) => r.weekday)).toEqual([3, 4]);
    expect(erros).toHaveLength(1);
    expect(erros[0]).toMatch(/dia 2 ignorado/);
  });

  it("weekday inválido e linha malformada viram erro, sem derrubar o resto", () => {
    const { rows, erros } = montarLinhasDeHorario("loja-1", [
      { weekday: 9, opens_at: "09:00", closes_at: "18:00" },
      "lixo",
      { weekday: 6, opens_at: "09:00", closes_at: "13:00" },
    ]);
    expect(rows.map((r) => r.weekday)).toEqual([6]);
    expect(erros).toHaveLength(2);
  });
});
