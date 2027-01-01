import { describe, expect, it } from "vitest";
import { linkDeAtraso } from "@/lib/horario/avisar-atraso";

const SP = "America/Sao_Paulo";
const base = {
  telefone: "61999990000",
  inicio: "2099-01-02T16:00:00Z", // 13:00 em Brasília
  fuso: SP,
  agora: new Date("2099-01-02T12:00:00Z"), // 09:00 do mesmo dia
};
const texto = (l: string) => decodeURIComponent(new URL(l).searchParams.get("text")!);

describe("avisar atraso", () => {
  it("no dia do horário: conversa com a loja e a hora da loja na mensagem", () => {
    const l = linkDeAtraso(base)!;
    expect(l.startsWith("https://wa.me/5561999990000?text=")).toBe(true);
    expect(texto(l)).toBe("Olá! Vou me atrasar uns minutos para o meu horário das 13:00.");
  });

  it("em outro dia: nada", () => {
    expect(linkDeAtraso({ ...base, agora: new Date("2099-01-01T12:00:00Z") })).toBeNull();
    expect(linkDeAtraso({ ...base, agora: new Date("2099-01-03T12:00:00Z") })).toBeNull();
  });

  it("o dia é o da LOJA, não o do aparelho: 01h UTC ainda é o dia anterior em Brasília", () => {
    const inicio = "2099-01-03T01:30:00Z"; // 22:30 do dia 2 em Brasília
    expect(
      linkDeAtraso({ ...base, inicio, agora: new Date("2099-01-02T20:00:00Z") }),
    ).not.toBeNull();
    expect(linkDeAtraso({ ...base, inicio, agora: new Date("2099-01-03T05:00:00Z") })).toBeNull();
    expect(
      texto(linkDeAtraso({ ...base, inicio, agora: new Date("2099-01-02T20:00:00Z") })!),
    ).toContain("22:30");
  });

  it("sem WhatsApp (sem telefone, fixo, 0800): nada", () => {
    for (const telefone of [null, undefined, "", "6133334444", "08006000000"]) {
      expect(linkDeAtraso({ ...base, telefone })).toBeNull();
    }
  });

  it("fuso inválido ou horário inválido: nada, nunca um horário errado", () => {
    expect(linkDeAtraso({ ...base, fuso: "Marte/Olympus" })).toBeNull();
    expect(linkDeAtraso({ ...base, inicio: "não é data" })).toBeNull();
  });

  it("meia-noite da loja vira 00:00, nunca 24:00", () => {
    const inicio = "2099-01-02T03:00:00Z"; // 00:00 do dia 2 em Brasília
    const l = linkDeAtraso({ ...base, inicio, agora: new Date("2099-01-02T10:00:00Z") })!;
    expect(texto(l)).toContain("das 00:00.");
  });
});
