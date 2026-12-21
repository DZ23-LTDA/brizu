import { describe, expect, it } from "vitest";

import { horariosPerto } from "@/lib/agenda/horarios-perto";

describe("horariosPerto", () => {
  it("devolve os mais próximos do pedido, antes e depois, em ordem de hora", () => {
    expect(
      horariosPerto(["08:00", "09:00", "09:30", "10:30", "11:00", "11:30", "15:00"], "10:00"),
    ).toEqual(["09:00", "09:30", "10:30", "11:00"]);
  });

  it("empate de distância fica com o mais cedo; o próprio pedido e repetidos saem", () => {
    expect(horariosPerto(["09:30", "10:00", "10:30", "10:30"], "10:00", 1)).toEqual(["09:30"]);
    expect(horariosPerto(["10:00", "10:00"], "10:00")).toEqual([]);
  });

  it("menos opções que o máximo devolve todas; lista vazia, vazio", () => {
    expect(horariosPerto(["16:00"], "10:00")).toEqual(["16:00"]);
    expect(horariosPerto([], "10:00")).toEqual([]);
  });

  it("rótulo inválido é ignorado; pedido inválido devolve os primeiros do dia", () => {
    expect(horariosPerto(["xx", "25:00", "11:00"], "10:00")).toEqual(["11:00"]);
    expect(horariosPerto(["14:00", "09:00", "11:00"], "", 2)).toEqual(["09:00", "11:00"]);
  });
});
