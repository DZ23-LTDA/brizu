/**
 * Relógio da loja (correção 5): dia, dia da semana e hora da loja não dependem
 * do fuso do processo. O truque antigo (toLocaleString + toISOString) só
 * acertava com o servidor em UTC.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  FUSO_PLATAFORMA,
  dataValida,
  diaDaSemana,
  diaNaLoja,
  hojeNaLoja,
  horaNaLoja,
  instanteNaLoja,
  instanteNaLojaMinutos,
  rotuloDia,
  somarDias,
} from "@/lib/shop-clock";

const TZ_ORIGINAL = process.env.TZ;
afterEach(() => {
  // sem TZ original, apaga (atribuir undefined gravaria a string "undefined")
  if (TZ_ORIGINAL === undefined) delete process.env.TZ;
  else process.env.TZ = TZ_ORIGINAL;
});

describe("relógio da loja", () => {
  // 23:30 de 26/11 em Brasília = 02:30 UTC de 27/11
  const QUASE_MEIA_NOITE = new Date("2026-11-27T02:30:00Z");

  it("hoje na loja é o dia de Brasília, não o de UTC", () => {
    expect(hojeNaLoja(QUASE_MEIA_NOITE, "America/Sao_Paulo")).toBe("2026-11-26");
    expect(diaNaLoja(QUASE_MEIA_NOITE, "UTC")).toBe("2026-11-27");
  });

  it("não muda com o fuso do processo", () => {
    for (const tz of ["UTC", "America/Sao_Paulo", "Asia/Tokyo", "America/Los_Angeles"]) {
      process.env.TZ = tz;
      expect(hojeNaLoja(QUASE_MEIA_NOITE, "America/Sao_Paulo")).toBe("2026-11-26");
      expect(diaDaSemana("2026-11-26")).toBe(4); // quinta
      expect(somarDias("2026-11-26", 1)).toBe("2026-11-27");
      expect(horaNaLoja(QUASE_MEIA_NOITE, "America/Sao_Paulo")).toBe(23);
    }
  });

  it("soma dias atravessando mês e ano", () => {
    expect(somarDias("2026-12-31", 1)).toBe("2027-01-01");
    expect(somarDias("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("o fuso da plataforma é America/Sao_Paulo (lembretes, Pix e Sofia dependem dele)", () => {
    expect(FUSO_PLATAFORMA).toBe("America/Sao_Paulo");
  });

  it("instanteNaLoja: meia-noite e 10:30 de Brasília, em qualquer fuso do processo", () => {
    for (const tz of ["UTC", "Asia/Tokyo", "America/Los_Angeles", "America/Sao_Paulo"]) {
      process.env.TZ = tz;
      expect(instanteNaLoja("2026-11-26", "00:00", "America/Sao_Paulo").toISOString()).toBe(
        "2026-11-26T03:00:00.000Z",
      );
      expect(instanteNaLoja("2026-11-26", "10:30", "America/Sao_Paulo").toISOString()).toBe(
        "2026-11-26T13:30:00.000Z",
      );
      expect(instanteNaLoja("2026-11-26", "10:30", "UTC").toISOString()).toBe(
        "2026-11-26T10:30:00.000Z",
      );
    }
  });

  it("instanteNaLoja recusa hora fora de 00:00–23:59", () => {
    expect(() => instanteNaLoja("2026-11-26", "10:75", "America/Sao_Paulo")).toThrow();
    expect(() => instanteNaLoja("2026-11-26", "24:00", "America/Sao_Paulo")).toThrow();
  });

  it("às 23:30 de Brasília (02:30 UTC do dia seguinte) o dia da agenda é o de Brasília", () => {
    const agora = new Date("2026-11-27T02:30:00Z");
    const hoje = hojeNaLoja(agora, "America/Sao_Paulo");
    expect(hoje).toBe("2026-11-26");
    // o intervalo do dia na loja contém o instante
    expect(instanteNaLoja(hoje, "00:00", "America/Sao_Paulo").getTime()).toBeLessThanOrEqual(
      agora.getTime(),
    );
    expect(
      instanteNaLoja(somarDias(hoje, 1), "00:00", "America/Sao_Paulo").getTime(),
    ).toBeGreaterThan(agora.getTime());
  });

  it("instanteNaLojaMinutos: minutos do dia na loja, passando da meia-noite para o dia seguinte", () => {
    for (const tz of ["UTC", "Asia/Tokyo", "America/Los_Angeles"]) {
      process.env.TZ = tz;
      expect(
        instanteNaLojaMinutos("2026-11-26", 9 * 60 + 15, "America/Sao_Paulo").toISOString(),
      ).toBe("2026-11-26T12:15:00.000Z");
      expect(
        instanteNaLojaMinutos("2026-11-26", 24 * 60 + 30, "America/Sao_Paulo").toISOString(),
      ).toBe("2026-11-27T03:30:00.000Z");
    }
  });

  it("rotuloDia mostra o dia da data pura em qualquer fuso do navegador", () => {
    for (const tz of ["UTC", "Asia/Tokyo", "America/Los_Angeles"]) {
      process.env.TZ = tz;
      expect(rotuloDia("2026-11-26", { day: "2-digit", month: "2-digit" })).toBe("26/11");
    }
  });

  it("meia-noite vira hora 0 (não 24)", () => {
    expect(horaNaLoja(new Date("2026-11-27T03:00:00Z"), "America/Sao_Paulo")).toBe(0);
  });

  it("data inválida é recusada (formato e calendário)", () => {
    expect(() => diaDaSemana("27/11/2026")).toThrow();
    expect(() => diaDaSemana("2026-02-31")).toThrow();
    expect(() => somarDias("2026-13-01", 0)).toThrow();
    expect(dataValida("2028-02-29")).toBe(true);
    expect(dataValida("2026-02-29")).toBe(false);
    expect(dataValida("0099-01-01")).toBe(false);
  });
});
