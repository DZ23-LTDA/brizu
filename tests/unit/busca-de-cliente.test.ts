import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { filtroDaBusca } from "@/lib/clientes/busca-de-cliente";

const telefone = (digitos: string) => ({
  coluna: "phone",
  operador: "like",
  valor: `%${digitos}%`,
});

describe("o que a busca de cliente procura", () => {
  // a ficha guarda DDD + número, sem 55 (migração 20261124002390)
  it.each([
    ["(11) 91234-5678", "11912345678"],
    ["+55 11 91234-5678", "11912345678"],
    ["5511912345678", "11912345678"],
    ["11 3333-4444", "1133334444"],
    ["+55 11 9123", "119123"],
    ["91234", "91234"],
    // DDD 55 (RS) não é o código do país
    ["(55) 99123-4567", "55991234567"],
  ])("telefone %s vira %s", (digitado, esperado) => {
    expect(filtroDaBusca(digitado)).toEqual(telefone(esperado));
  });

  it("nome: acha com ou sem acento, nos dois sentidos", () => {
    for (const digitado of ["joao", "João", "JOÃO"]) {
      const filtro = filtroDaBusca(digitado)!;
      expect(filtro.coluna).toBe("name");
      const re = new RegExp(filtro.valor, "i");
      expect(re.test("João da Silva")).toBe(true);
      expect(re.test("Joao")).toBe(true);
      expect(re.test("Joana")).toBe(false);
    }
  });

  it("sinais de expressão regular no nome são texto, não comando", () => {
    const re = new RegExp(filtroDaBusca("Ana (mãe) +1.*")!.valor, "i");
    expect(re.test("ana (mae) +1.* souza")).toBe(true);
    expect(re.test("ana mae 1")).toBe(false);
  });

  it("texto colado enorme é cortado em 80 letras", () => {
    expect(filtroDaBusca("z".repeat(500))!.valor).toBe("z".repeat(80));
  });

  it("nada digitado (ou só sinais) não filtra", () => {
    expect(filtroDaBusca("   ")).toBeNull();
    expect(filtroDaBusca("()-")).toBeNull();
  });
});
