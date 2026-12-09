import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REAL_FEATURES } from "@/lib/features-inventory";

// /funcionalidades só promete o que está provado de ponta a ponta (G2): a
// Sofia depende de um gateway de IA externo que não foi provado no PC.
describe("/funcionalidades só promete o que está provado", () => {
  it("o assistente com IA aparece como planejado, sem prometer o que faz", () => {
    const ia = REAL_FEATURES.find((f) => f.id === "sofia");
    expect(ia?.status).toBe("PLANNED");
    expect(ia?.description).toMatch(/em breve/i);
  });

  it("nenhum cartão dado como pronto cita a Sofia", () => {
    for (const f of REAL_FEATURES.filter((x) => x.status === "IMPLEMENTED")) {
      expect(`${f.title} ${f.description}`).not.toMatch(/sofia/i);
    }
  });

  it("a descrição da página (meta) e as fotos de tela não citam a Sofia", () => {
    const rota = readFileSync(
      new URL("../../src/routes/funcionalidades.tsx", import.meta.url),
      "utf8",
    );
    const meta = /description:\s*"([^"]*)"/.exec(rota)?.[1] ?? "";
    expect(meta).not.toBe("");
    expect(meta).not.toMatch(/sofia/i);
    const fotos = /const TELAS_REAIS = new Set\(\[([\s\S]*?)\]\)/.exec(rota)?.[1] ?? "";
    expect(fotos).toMatch(/"agenda"/);
    expect(fotos).not.toMatch(/"sofia"/);
  });
});
