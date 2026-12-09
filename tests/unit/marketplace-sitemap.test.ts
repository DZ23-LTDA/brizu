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
        // as duas grafias ("Águas Lindas" e "Aguas Lindas") têm o mesmo city_slug no banco
        { city_slug: "aguas-lindas", state: "GO", updated_at: "2026-10-09T15:00:00Z" },
        { city_slug: "aguas-lindas", state: "go", updated_at: "2026-10-08T15:00:00Z" },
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
        [{ city_slug: "sao-paulo", state: "SP", updated_at: null }],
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
