import { describe, it, expect } from "vitest";
import { parseAppBarberText } from "@/lib/loja/appbarber-parse";

describe("parseAppBarberText", () => {
  it("extrai rating + nome + endereço + bairro + CEP + cidade + UF de linha BR canônica", () => {
    const raw =
      "5.0Barbearia ZiguiRua Vereador Vitório Cassiano , 86 - 12403600 Loteamento Residencial Carangola - Pindamonhangaba/SP";
    const p = parseAppBarberText(raw)!;
    expect(p.rating).toBe(5);
    expect(p.name).toBe("Barbearia Zigui");
    expect(p.address).toContain("Rua Vereador");
    expect(p.zip).toBe("12403-600");
    expect(p.neighborhood).toBe("Loteamento Residencial Carangola");
    expect(p.city).toBe("Pindamonhangaba");
    expect(p.state).toBe("SP");
    expect(p.isBrazil).toBe(true);
  });

  it("retorna rating null quando ausente e ainda extrai nome", () => {
    const p = parseAppBarberText("Studio XAvenida Brasil, 100 - 01000000 Centro - São Paulo/SP")!;
    expect(p.rating).toBeNull();
    expect(p.name).toBe("Studio X");
    expect(p.state).toBe("SP");
    expect(p.isBrazil).toBe(true);
  });

  it("marca como não-BR quando UF é estrangeira", () => {
    const p = parseAppBarberText("4.5Salao LXAvenida Liberdade 100 Lisboa/PT");
    // Sem padrão completo de tail, ainda assim não deve marcar BR
    expect(p?.isBrazil).toBe(false);
  });

  it("retorna estrutura mínima quando não há 'Rua/Avenida' no texto", () => {
    const p = parseAppBarberText("4.0Apenas Um Nome Solto")!;
    expect(p.name).toBe("Apenas Um Nome Solto");
    expect(p.address).toBeNull();
    expect(p.city).toBeNull();
    expect(p.isBrazil).toBe(false);
  });

  it("retorna null para entrada vazia ou nula", () => {
    expect(parseAppBarberText("")).toBeNull();
    expect(parseAppBarberText(null)).toBeNull();
    expect(parseAppBarberText(undefined)).toBeNull();
  });
});
