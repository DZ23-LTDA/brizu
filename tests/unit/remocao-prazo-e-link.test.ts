import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PRAZO_RESPOSTA_REMOCAO_DIAS } from "@/lib/marketplace/remocao";

/*
 * G4 (fechamento): o prazo de resposta do pedido de remoção (15 dias, compromisso
 * do Brizu) está escrito na Política sem atribuí-lo a um artigo que trata de
 * outro direito (o art. 19, II é o do acesso), e a página de reivindicar oferece a
 * remoção ao lado, como o cartão do catálogo.
 */
const ler = (arquivo: string) =>
  readFileSync(resolve(__dirname, "../..", arquivo), "utf8").replace(/\s+/g, " ");

describe("prazo do pedido de remoção", () => {
  it("é de 15 dias", () => {
    expect(PRAZO_RESPOSTA_REMOCAO_DIAS).toBe(15);
  });

  it("a Política explica a remoção do perfil não reivindicado e o prazo", () => {
    const politica = ler("src/routes/politica.tsx");
    expect(politica).toContain("Remover este estabelecimento");
    expect(politica).toContain("o perfil sai da vitrine na hora");
    expect(politica).toContain("responde em até {PRAZO_RESPOSTA_REMOCAO_DIAS} dias.");
    expect(politica).not.toContain("art. 19");
    expect(politica).toContain("Última atualização: 21 de dezembro de 2026.");
  });

  it("tela e Política usam a mesma constante, sem número solto", () => {
    for (const arquivo of [
      "src/routes/politica.tsx",
      "src/components/marketplace/remover-estabelecimento.tsx",
    ]) {
      const texto = ler(arquivo);
      expect(texto).toContain("PRAZO_RESPOSTA_REMOCAO_DIAS");
      expect(texto).not.toMatch(/até 15 dias/);
    }
  });
});

describe("remoção a partir da reivindicação", () => {
  const pagina = ler("src/routes/reivindicar.$slug.tsx");

  it("oferece o link para /remover/<slug>", () => {
    expect(pagina).toContain("Remover este estabelecimento");
    expect(pagina).toContain("href={`/remover/${profile.slug}`}");
  });

  it("só para perfil publicado: o /remover não atende o que não está na vitrine", () => {
    const inicio = pagina.indexOf("{profile.published ? ( <p");
    const link = pagina.indexOf("/remover/${profile.slug}");
    expect(inicio).toBeGreaterThan(-1);
    expect(link).toBeGreaterThan(inicio);
  });
});
