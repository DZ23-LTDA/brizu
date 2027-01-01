import { describe, expect, it } from "vitest";

import { textoDoExpediente } from "@/lib/agenda/expediente/texto-do-expediente";

const dia = (
  abre: string | null,
  fecha: string | null,
  closed = false,
  ini: string | null = null,
  fim: string | null = null,
) => ({
  opens_at: abre,
  closes_at: fecha,
  closed,
  break_start: ini,
  break_end: fim,
});

describe("o que a Sofia fala do expediente (F20)", () => {
  it("dia comum, com e sem intervalo", () => {
    expect(textoDoExpediente(dia("09:00", "19:00"), "segunda")).toBe("segunda: 09:00–19:00");
    expect(textoDoExpediente(dia("09:00", "19:00", false, "12:00", "13:00"), "segunda")).toBe(
      "segunda: 09:00–19:00 (intervalo 12:00–13:00)",
    );
  });
  it("fechado", () => {
    expect(textoDoExpediente(dia("09:00", "19:00", true), "domingo")).toBe("domingo: fechado");
  });
  it("passa da meia-noite: diz que fecha de madrugada, no dia seguinte", () => {
    expect(textoDoExpediente(dia("18:00", "02:00"), "sexta")).toBe(
      "sexta: 18:00–02:00 (fecha de madrugada, no dia seguinte)",
    );
  });
  it("abertura igual ao fechamento: manda confirmar com a loja, sem inventar horário", () => {
    expect(textoDoExpediente(dia("09:00", "09:00"), "sábado")).toBe(
      "sábado: horário a confirmar com o estabelecimento",
    );
  });
});
