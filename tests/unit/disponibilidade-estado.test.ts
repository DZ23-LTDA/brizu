import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  estadoDaDisponibilidade,
  NOTAS_DE_DIA_SEM_HORARIO,
  NOTAS_DE_FALHA,
} from "@/lib/disponibilidade-estado";

/** O que o servidor diz de cada resposta: só a falha nunca vale como "sem horários". */
describe("estado da disponibilidade", () => {
  it("com horários, sejam quais forem as notas", () => {
    expect(estadoDaDisponibilidade({ slots: [{}], notes: [] })).toBe("com_horarios");
    expect(estadoDaDisponibilidade({ slots: [{}], notes: ["fully_booked"] })).toBe("com_horarios");
  });

  it.each([
    "fully_booked",
    "shop_closed_this_weekday",
    "shop_closed_holiday",
    "business_hours_not_configured",
    "booking_date_in_past",
    "booking_too_far_ahead",
  ])("vazio de verdade (%s)", (nota) => {
    expect(estadoDaDisponibilidade({ slots: [], notes: [nota] })).toBe("sem_horarios");
  });

  it.each([
    ["availability_dependency_error"],
    ["shop_not_available"],
    ["shop_timezone_invalid"],
    ["invalid_date"],
    ["professional_not_found"],
    ["no_active_professionals"],
    ["nota_que_ninguem_conhece"],
  ])("vazio por falha (%s)", (nota) => {
    expect(estadoDaDisponibilidade({ slots: [], notes: [nota] })).toBe("falha");
  });

  it("toda nota que o motor emite está classificada, em uma lista só", () => {
    // as duas etapas do motor: ler e resolver
    const motor = ["src/lib/availability.server.ts", "src/lib/agenda/motor/resolver-dia.ts"]
      .map((arquivo) => readFileSync(arquivo, "utf8"))
      .join("\n");
    const emitidas = new Set<string>();
    for (const m of motor.matchAll(/notes(?:\.push\(|: \[)\s*"([a-z_]+)"/g)) emitidas.add(m[1]!);
    for (const m of motor.matchAll(/"(fully_booked|[a-z_]+_error|[a-z_]+_invalid)"/g))
      emitidas.add(m[1]!);
    expect(emitidas.size).toBeGreaterThan(8);
    for (const nota of emitidas) {
      const nas = [NOTAS_DE_DIA_SEM_HORARIO.has(nota), NOTAS_DE_FALHA.has(nota)].filter(Boolean);
      expect(nas.length, `nota "${nota}" do motor sem classificação (ou em duas listas)`).toBe(1);
    }
  });

  it("vazio sem nenhuma nota ou com falha misturada não prova nada", () => {
    expect(estadoDaDisponibilidade({ slots: [], notes: [] })).toBe("falha");
    expect(estadoDaDisponibilidade({ slots: [], notes: ["fully_booked", "invalid_date"] })).toBe(
      "falha",
    );
  });
});
