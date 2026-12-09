import { describe, expect, it } from "vitest";
import { buildMarketplaceSitemapEntries, renderSitemapXml } from "@/lib/marketplace/sitemap";

describe("marketplace sitemap", () => {
  it("publishes profiles and canonical geographic pages without duplicates", () => {
    const entries = buildMarketplaceSitemapEntries(
      [
        { slug: "barbearia-a", updated_at: "2026-10-09T15:00:00Z" },
        { slug: "barbearia-b", updated_at: "2026-10-08T15:00:00Z" },
      ],
      [
        // as grafias ("Águas Lindas", "Aguas Lindas") têm o mesmo city_slug no banco;
        // três lojas ativas: o mínimo para a cidade entrar (G4)
        { city_slug: "aguas-lindas", state: "GO", updated_at: "2026-10-09T15:00:00Z" },
        { city_slug: "aguas-lindas", state: "go", updated_at: "2026-10-08T15:00:00Z" },
        { city_slug: "aguas-lindas", state: "GO", updated_at: "2026-10-07T15:00:00Z" },
      ],
    );

    expect(entries.map(({ path }) => path)).toEqual([
      "/barbearia-a",
      "/barbearia-b",
      "/sou-cliente/uf/go",
      "/buscar/go/aguas-lindas",
    ]);
    expect(entries[0]?.lastmod).toBe("2026-10-09");
  });

  it("serializes only the canonical public paths supplied to it", () => {
    const xml = renderSitemapXml(
      "https://brizu.com.br",
      buildMarketplaceSitemapEntries(
        [{ slug: "barbearia-a", updated_at: null }],
        [
          { city_slug: "sao-paulo", state: "SP", updated_at: null },
          { city_slug: "sao-paulo", state: "SP", updated_at: null },
          { city_slug: "sao-paulo", state: "SP", updated_at: null },
        ],
      ),
    );

    expect(xml).toContain("<loc>https://brizu.com.br/buscar/sp/sao-paulo</loc>");
    expect(xml).toContain("<loc>https://brizu.com.br/barbearia-a</loc>");
    expect(xml).not.toContain("/admin");
    expect(xml).not.toContain("/sou-cliente/sao-paulo");
  });

  it("cidade só sai da vitrine elegível: perfil de catálogo não publica a cidade dele (TEC-16)", () => {
    const caminhos = buildMarketplaceSitemapEntries([
      { slug: "pre-cadastro-sem-agenda", updated_at: null },
    ]).map((e) => e.path);
    expect(caminhos).toEqual(["/pre-cadastro-sem-agenda"]);
  });

  it("UF que a página não acharia e slug fora do formato não viram URL (TEC-16)", () => {
    const caminhos = buildMarketplaceSitemapEntries(
      [],
      [
        { city_slug: "registro", state: " SP", updated_at: null },
        { city_slug: "registro", state: "São Paulo", updated_at: null },
        { city_slug: "Registro", state: "MG", updated_at: null },
        { city_slug: "", state: "RJ", updated_at: null },
        { city_slug: null, state: "BA", updated_at: null },
      ],
    ).map((e) => e.path);
    expect(caminhos).toEqual(["/sou-cliente/uf/mg", "/sou-cliente/uf/rj", "/sou-cliente/uf/ba"]);
  });
});

describe("G4: cidade só entra no sitemap com 3 lojas ativas ou mais", () => {
  const loja = (city_slug: string, state: string) => ({ city_slug, state, updated_at: null });

  it("2 lojas: fora; 3 lojas: dentro; a UF entra com uma", () => {
    const caminhos = buildMarketplaceSitemapEntries(
      [],
      [
        loja("registro", "SP"),
        loja("registro", "SP"),
        loja("santos", "SP"),
        loja("santos", "SP"),
        loja("santos", "SP"),
        loja("cidade-unica", "MG"),
      ],
    ).map((e) => e.path);
    expect(caminhos).toContain("/buscar/sp/santos");
    expect(caminhos).not.toContain("/buscar/sp/registro");
    expect(caminhos).not.toContain("/buscar/mg/cidade-unica");
    expect(caminhos).toContain("/sou-cliente/uf/sp");
    expect(caminhos).toContain("/sou-cliente/uf/mg");
  });

  it("conta por UF + cidade: mesmo nome em estados diferentes não soma", () => {
    const caminhos = buildMarketplaceSitemapEntries(
      [],
      [loja("bom-jesus", "PI"), loja("bom-jesus", "PI"), loja("bom-jesus", "RS")],
    ).map((e) => e.path);
    expect(caminhos.filter((c) => c.startsWith("/buscar/"))).toEqual([]);
  });

  it("loja com UF ou slug fora do formato não conta para a cidade", () => {
    const caminhos = buildMarketplaceSitemapEntries(
      [],
      [loja("lins", "SP"), loja("lins", "SP"), loja("lins", " SP"), loja("Lins", "SP")],
    ).map((e) => e.path);
    expect(caminhos).not.toContain("/buscar/sp/lins");
  });
});

describe("sitemap sem nome reservado", () => {
  it("cadastro antigo com nome de página fixa não entra no sitemap", async () => {
    const { buildMarketplaceSitemapEntries: montar } = await import("@/lib/marketplace/sitemap");
    const caminhos = montar([
      { slug: "llms-full", updated_at: null },
      { slug: "loja-boa", updated_at: null },
    ]).map((e) => e.path);
    expect(caminhos).toContain("/loja-boa");
    expect(caminhos).not.toContain("/llms-full");
  });
});
