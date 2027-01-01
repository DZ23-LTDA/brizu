import { describe, expect, it } from "vitest";
import { diasFechadosDoExpediente } from "@/lib/agenda/expediente/dias-fechados.functions";

const aberto = (weekday: number) => ({
  weekday,
  closed: false,
  opens_at: "09:00",
  closes_at: "18:00",
});

describe("dias fechados do expediente", () => {
  it("bloqueia só o que está explicitamente fechado ou sem horário", () => {
    const linhas = [
      { weekday: 0, closed: true, opens_at: null, closes_at: null },
      aberto(1),
      aberto(2),
      aberto(3),
      aberto(4),
      aberto(5),
      { weekday: 6, closed: false, opens_at: null, closes_at: null },
    ];
    expect(diasFechadosDoExpediente(linhas)).toEqual([0, 6]);
  });

  it("abertura igual ao fechamento aparece como dia fechado, como o motor (F20)", () => {
    const linhas = [
      aberto(1),
      aberto(2),
      { weekday: 3, closed: false, opens_at: "10:00", closes_at: "10:00" },
      { weekday: 4, closed: false, opens_at: "00:00", closes_at: "00:00" },
      { weekday: 5, closed: false, opens_at: "18:00", closes_at: "02:00" },
    ];
    // quarta (3) e os dias sem linha (0 e 6) são fechados; quinta 24 h e sexta noturna ficam abertas
    expect(diasFechadosDoExpediente(linhas)).toEqual([0, 3, 6]);
  });

  it("sem expediente cadastrado, não bloqueia nada", () => {
    expect(diasFechadosDoExpediente([])).toEqual([]);
  });

  it("todos os dias fechados é configuração incompleta: não bloqueia", () => {
    const tudoFechado = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      closed: true,
      opens_at: null,
      closes_at: null,
    }));
    expect(diasFechadosDoExpediente(tudoFechado)).toEqual([]);
  });

  it("dia sem linha conta como fechado (mesma regra da disponibilidade)", () => {
    // Seis linhas: falta o domingo (0).
    expect(diasFechadosDoExpediente([1, 2, 3, 4, 5, 6].map(aberto))).toEqual([0]);
  });

  it("ignora dia da semana inválido", () => {
    expect(
      diasFechadosDoExpediente([{ weekday: 9, closed: true, opens_at: null, closes_at: null }]),
    ).toEqual([]);
  });
});
