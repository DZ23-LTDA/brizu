import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MARCA } from "@/lib/infra/marca";
import { linkWhatsappHumano } from "@/lib/atendimento/whatsapp-humano";

/*
 * G6, item 5: botão de falar com uma pessoa em /planos e no cadastro da empresa,
 * com o número real do atendimento (o mesmo do botão flutuante), nunca inventado.
 */
describe("WhatsApp humano", () => {
  it("usa o número do atendimento e diz de que página a pessoa veio", () => {
    const url = new URL(linkWhatsappHumano("planos"));
    expect(url.origin + url.pathname).toBe(`https://wa.me/${MARCA.whatsappSuporte}`);
    expect(MARCA.whatsappSuporte).toMatch(/^55\d{10,11}$/);
    expect(url.searchParams.get("text")).toBe(
      "Olá! Estou na página de planos do Brizu e quero falar com uma pessoa. [origem:BRIZU]",
    );
  });

  it("aparece em /planos e no cadastro da empresa", () => {
    expect(readFileSync("src/routes/planos.tsx", "utf8")).toContain(
      '<WhatsappHumano pagina="planos" />',
    );
    expect(readFileSync("src/routes/_authenticated/comecar.tsx", "utf8")).toContain(
      '<WhatsappHumano pagina="cadastro da empresa"',
    );
  });
});
