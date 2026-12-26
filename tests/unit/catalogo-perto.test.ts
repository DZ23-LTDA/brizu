import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { arredondarCoordenada, RAIOS_KM } from "@/lib/loja/catalogo-perto.functions";

describe("busca perto de mim: privacidade da posição", () => {
  it("arredonda para 3 casas (~100 m) antes de ir ao banco", () => {
    expect(arredondarCoordenada(-15.8001234)).toBe(-15.8);
    expect(arredondarCoordenada(-47.8809876)).toBe(-47.881);
    expect(arredondarCoordenada(0.00049)).toBe(0);
  });

  it("só aceita raios fixos e no máximo 50 km", () => {
    expect([...RAIOS_KM]).toEqual([5, 10, 25, 50]);
  });

  it("nova busca na URL remonta o catálogo (filtros e GPS não ficam velhos)", () => {
    const rota = readFileSync("src/routes/sou-cliente.index.tsx", "utf8");
    expect(rota).toContain("const chave = JSON.stringify(search);");
    expect(rota).toMatch(/<BarberCatalog\s+key=\{chave\}/);
    expect(rota).toContain("<Onde key={chave}");
  });
});
