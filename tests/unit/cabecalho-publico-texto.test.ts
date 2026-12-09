import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// G3: o cabeçalho público diz o que o Brizu faz, sem termo vago.
const cabecalho = readFileSync(
  resolve(__dirname, "../..", "src/components/public/public-header.tsx"),
  "utf8",
);

describe("texto do cabeçalho público", () => {
  it("sem 'Plataforma Premium'", () => {
    expect(cabecalho).not.toMatch(/Plataforma Premium/i);
  });

  it("diz o que o produto faz", () => {
    expect(cabecalho).toContain("Agendamento online para beleza e bem-estar");
  });
});
