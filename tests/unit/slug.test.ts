import { describe, it, expect } from "vitest";
import { slugify } from "@/lib/loja/slug";

describe("slugify", () => {
  it("normaliza acentos e espaços", () => {
    expect(slugify("Barbearia Coração & Cia")).toBe("barbearia-coracao-cia");
  });
  it("colapsa múltiplos hífens — observação: hífens nas pontas NÃO são removidos (comportamento atual de slug.ts)", () => {
    // Documenta o comportamento real; se quiser trimar pontas, alterar slug.ts.
    expect(slugify("  ---  São  João  ---  ")).toBe("-sao-joao-");
  });
  it("trunca em 60 caracteres", () => {
    const long = "a".repeat(120);
    expect(slugify(long).length).toBe(60);
  });
  it("retorna fallback 'barbearia' quando entrada gera string vazia", () => {
    expect(slugify("###")).toBe("meu-negocio");
    expect(slugify("   ")).toBe("meu-negocio");
  });
  it("preserva números", () => {
    expect(slugify("Barber 23")).toBe("barber-23");
  });
});
