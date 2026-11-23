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
      "/barbearia/barbearia-a",
      "/sou-cliente/uf/go",
      "/buscar/go/aguas-lindas",
      "/barbearia/barbearia-b",
    ]);
    expect(entries[0]?.lastmod).toBe("2026-10-09");
  });

  it("serializes only the canonical public paths supplied to it", () => {
    const xml = renderSitemapXml(
      "https://www.dz23barber.com.br",
      buildMarketplaceSitemapEntries([
        { slug: "barbearia-a", updated_at: null, city: "São Paulo", state: "SP" },
      ]),
    );

    expect(xml).toContain("<loc>https://www.dz23barber.com.br/buscar/sp/sao-paulo</loc>");
    expect(xml).toContain("<loc>https://www.dz23barber.com.br/barbearia/barbearia-a</loc>");
    expect(xml).not.toContain("/admin");
    expect(xml).not.toContain("/sou-cliente/sao-paulo");
  });
});
