import { describe, expect, it } from "vitest";
import { buildMarketplaceSitemapEntries, renderSitemapXml } from "@/lib/marketplace/sitemap";

describe("marketplace sitemap", () => {
  it("publishes profiles and canonical geographic pages without duplicates", () => {
    const entries = buildMarketplaceSitemapEntries([
      {
        slug: "barbearia-a",
        updated_at: "2026-10-09T15:00:00Z",
        city: "Águas Lindas",
        state: "GO",
      },
      {
        slug: "barbearia-b",
        updated_at: "2026-10-08T15:00:00Z",
        city: "Aguas Lindas",
        state: "go",
      },
    ]);

    expect(entries.map(({ path }) => path)).toEqual([
      "/barbearia-a",
      "/sou-cliente/uf/go",
      "/buscar/go/aguas-lindas",
      "/barbearia-b",
    ]);
    expect(entries[0]?.lastmod).toBe("2026-10-09");
  });

  it("serializes only the canonical public paths supplied to it", () => {
    const xml = renderSitemapXml(
      "https://brizu.com.br",
      buildMarketplaceSitemapEntries([
        { slug: "barbearia-a", updated_at: null, city: "São Paulo", state: "SP" },
      ]),
    );

    expect(xml).toContain("<loc>https://brizu.com.br/buscar/sp/sao-paulo</loc>");
    expect(xml).toContain("<loc>https://brizu.com.br/barbearia-a</loc>");
    expect(xml).not.toContain("/admin");
    expect(xml).not.toContain("/sou-cliente/sao-paulo");
  });
});

describe("sitemap sem nome reservado", () => {
  it("cadastro antigo com nome de página fixa não entra no sitemap", async () => {
    const { buildMarketplaceSitemapEntries: montar } = await import("@/lib/marketplace/sitemap");
    const caminhos = montar([
      { slug: "llms-full", state: "DF", city: "Brasília", updated_at: null },
      { slug: "loja-boa", state: "DF", city: "Brasília", updated_at: null },
    ] as never).map((e) => e.path);
    expect(caminhos).toContain("/loja-boa");
    expect(caminhos).not.toContain("/llms-full");
  });
});
