import { describe, expect, it } from "vitest";

import {
  linhasDoModelo,
  MODELOS_EXPEDIENTE,
  type ModeloExpediente,
} from "@/lib/agenda/expediente/expediente-modelos";
import { horarioDoDiaValido } from "@/lib/agenda/expediente/horario-valido";

// Os modelos do assistente passam pela regra única do horário (F20) antes de ir ao banco.

describe("modelos de expediente", () => {
  it("todos os dias de todos os modelos são válidos", () => {
    for (const m of MODELOS_EXPEDIENTE) {
      for (const d of m.dias) expect(horarioDoDiaValido(d), `${m.id} dia ${d.weekday}`).toBe(true);
    }
  });

  it("as linhas levam a loja e os sete dias", () => {
    const linhas = linhasDoModelo("loja-1", MODELOS_EXPEDIENTE[0]!);
    expect(linhas).toHaveLength(7);
    expect(linhas.every((l) => l.shop_id === "loja-1")).toBe(true);
  });

  it("um modelo com abertura igual ao fechamento nunca é gravado", () => {
    const ruim: ModeloExpediente = {
      id: "comercial",
      nome: "x",
      resumo: "x",
      dias: [
        {
          weekday: 1,
          closed: false,
          opens_at: "09:00",
          closes_at: "09:00",
          break_start: null,
          break_end: null,
        },
      ],
    };
    expect(() => linhasDoModelo("loja-1", ruim)).toThrow("Modelo de horário inválido.");
  });
});
