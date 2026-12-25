import { describe, expect, it } from "vitest";

import { horaDoModelo } from "@/lib/sofia/hora-do-modelo";

const MANAUS = "America/Manaus";
const iso = (texto: string, fuso = MANAUS) => {
  const r = horaDoModelo(texto, fuso);
  return r.ok ? r.instante.toISOString() : r.error;
};

describe("hora que o modelo de IA pede", () => {
  it.each([
    ["em UTC, como list_availability devolve", "2026-12-01T14:00:00.000Z"],
    ["sem deslocamento: o relógio da loja", "2026-12-01T10:00:00"],
    ["com o deslocamento da loja", "2026-12-01T10:00:00-04:00"],
    ["sem segundos e com espaço", "2026-12-01 10:00-04:00"],
  ])("%s", (_caso, texto) => {
    expect(iso(texto)).toBe("2026-12-01T14:00:00.000Z");
  });

  it("o -03:00 de costume numa loja de Manaus é recusado: viraria 09:00", () => {
    expect(iso("2026-12-01T10:00:00-03:00")).toBe("fuso_da_loja");
    expect(iso("2026-12-01T10:00:00-03:00", "America/Sao_Paulo")).toBe("2026-12-01T13:00:00.000Z");
  });

  it.each(["", "amanhã às 10", "2026-13-01T10:00:00Z", "2026-12-01T25:00:00", "2026-12-01"])(
    "inválida: %s",
    (texto) => {
      expect(iso(texto)).toBe("invalid_datetime");
    },
  );
});
