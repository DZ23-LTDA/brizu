/**
 * Data e hora do painel saem no fuso da loja, não no de quem renderiza
 * (o servidor roda em UTC). Bug 3 do diagnóstico de desemaranho.
 */
import { describe, expect, it } from "vitest";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";

describe("formatTimeBR / formatDateBR no fuso da loja", () => {
  it("hora em São Paulo, mesmo com o processo em UTC", () => {
    // 13:30 UTC = 10:30 em São Paulo
    expect(formatTimeBR("2026-11-27T13:30:00Z", "America/Sao_Paulo")).toBe("10:30");
  });

  it("perto da meia-noite o dia é o da loja", () => {
    // 02:00 UTC do dia 27 ainda é 23:00 do dia 26 em São Paulo
    expect(formatDateBR("2026-11-27T02:00:00Z", "America/Sao_Paulo")).toBe("26/11/2026");
    expect(formatTimeBR("2026-11-27T02:00:00Z", "America/Sao_Paulo")).toBe("23:00");
  });

  it("aceita outro fuso quando a loja tiver", () => {
    expect(formatTimeBR("2026-11-27T13:30:00Z", "America/Manaus")).toBe("09:30");
  });

  it("data pura não muda de dia", () => {
    expect(formatDateBR("2026-11-27", "America/Sao_Paulo")).toBe("27/11/2026");
  });

  it("fuso vazio ou inválido (dado legado) não derruba a tela: cai no de Brasília", () => {
    expect(formatTimeBR("2026-11-27T13:30:00Z", "")).toBe("10:30");
    expect(formatDateBR("2026-11-27T02:00:00Z", "Fuso/Inexistente")).toBe("26/11/2026");
  });

  it("data pura não ganha hora inventada", () => {
    expect(formatTimeBR("2026-11-27", "America/Sao_Paulo")).toBe("");
  });

  it("aceita Date", () => {
    expect(formatDateBR(new Date("2026-01-05T15:00:00Z"), "America/Sao_Paulo")).toBe("05/01/2026");
  });
});
