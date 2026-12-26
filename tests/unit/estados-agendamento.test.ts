/**
 * Tabela única de estados de agendamento (correção 3): os grupos cobrem o enum
 * do banco sem sobra nem buraco, e "ocupa o horário" é a mesma regra do SQL.
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EM_ABERTO,
  ENCERRADO,
  FILTRO_LIBERA_HORARIO,
  LIBERA_HORARIO,
  OCUPA_HORARIO,
  STATUS_AGENDAMENTO,
  emAberto,
  encerrado,
  ocupaHorario,
} from "@/lib/estados-agendamento";

const MIGRACOES = resolve(__dirname, "../../supabase/migrations");
const sqlTudo = readdirSync(MIGRACOES)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(resolve(MIGRACOES, f), "utf8"))
  .join("\n");

describe("estados de agendamento", () => {
  it("são exatamente os do enum appointment_status do banco", () => {
    const m = /CREATE TYPE public\.appointment_status AS ENUM \(([^)]*)\)/i.exec(sqlTudo);
    expect(m).not.toBeNull();
    const doBanco = [...m![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    expect([...STATUS_AGENDAMENTO].sort()).toEqual(doBanco);
  });

  it("ocupa + libera = todos, sem sobreposição (igual ao NOT IN do SQL)", () => {
    expect([...OCUPA_HORARIO, ...LIBERA_HORARIO].sort()).toEqual([...STATUS_AGENDAMENTO].sort());
    expect(OCUPA_HORARIO.filter((s) => (LIBERA_HORARIO as readonly string[]).includes(s))).toEqual(
      [],
    );
    // a regra das RPCs de reserva
    expect(sqlTudo).toMatch(/status NOT IN \('canceled', ?'no_show'\)/i);
    expect(FILTRO_LIBERA_HORARIO).toBe("(canceled,no_show)");
  });

  it("em aberto + encerrado = todos, sem sobreposição", () => {
    expect([...EM_ABERTO, ...ENCERRADO].sort()).toEqual([...STATUS_AGENDAMENTO].sort());
  });

  it("predicados", () => {
    expect(ocupaHorario("completed")).toBe(true);
    expect(ocupaHorario("no_show")).toBe(false);
    expect(emAberto("pending")).toBe(true);
    expect(emAberto("completed")).toBe(false);
    expect(encerrado("canceled")).toBe(true);
    expect(encerrado(null)).toBe(false);
  });
});
