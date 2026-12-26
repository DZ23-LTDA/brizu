import { describe, expect, it } from "vitest";
import { buildMarketplaceSitemapEntries, renderSitemapXml } from "@/lib/marketplace/sitemap";

/** Par (UF, cidade) como a função do banco entrega (R22): uma linha por par. */
const par = (
  city_slug: string | null,
  state: string | null,
  lojas: number,
  updated_at: string | null = null,
) => ({ city_slug, state, lojas, updated_at });

describe("marketplace sitemap", () => {
  it("publishes profiles and canonical geographic pages without duplicates", () => {
    const entries = buildMarketplaceSitemapEntries(
      [
        { slug: "barbearia-a", updated_at: "2026-10-09T15:00:00Z" },
        { slug: "barbearia-b", updated_at: "2026-10-08T15:00:00Z" },
      ],
      // as grafias ("Águas Lindas", "Aguas Lindas") têm o mesmo city_slug no banco;
      // três lojas ativas: o mínimo para a cidade entrar (G4)
      [par("aguas-lindas", "go", 3, "2026-10-09T15:00:00Z")],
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
        [par("sao-paulo", "sp", 3)],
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
        par("registro", " SP", 3),
        par("registro", "São Paulo", 3),
        par("Registro", "MG", 3),
        par("", "RJ", 3),
        par(null, "BA", 3),
      ],
    ).map((e) => e.path);
    expect(caminhos).toEqual(["/sou-cliente/uf/mg", "/sou-cliente/uf/rj", "/sou-cliente/uf/ba"]);
  });

  it("a data da UF e da cidade é a da loja atualizada por último (R22)", () => {
    const entradas = buildMarketplaceSitemapEntries(
      [],
      [
        par("santos", "sp", 3, "2026-10-01T10:00:00Z"),
        par("campinas", "sp", 4, "2026-11-20T10:00:00Z"),
        par("lins", "sp", 1, null),
      ],
    );
    const data = (p: string) => entradas.find((e) => e.path === p)?.lastmod;
    expect(data("/sou-cliente/uf/sp")).toBe("2026-11-20");
    expect(data("/buscar/sp/santos")).toBe("2026-10-01");
    expect(data("/buscar/sp/campinas")).toBe("2026-11-20");
  });
});

describe("G4: cidade só entra no sitemap com 3 lojas ativas ou mais", () => {
  it("2 lojas: fora; 3 lojas: dentro; a UF entra com uma", () => {
    const caminhos = buildMarketplaceSitemapEntries(
      [],
      [par("registro", "sp", 2), par("santos", "sp", 3), par("cidade-unica", "mg", 1)],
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
      [par("bom-jesus", "pi", 2), par("bom-jesus", "rs", 1)],
    ).map((e) => e.path);
    expect(caminhos.filter((c) => c.startsWith("/buscar/"))).toEqual([]);
  });

  it("o mesmo par repetido (UF com outra caixa) soma as lojas", () => {
    const caminhos = buildMarketplaceSitemapEntries(
      [],
      [par("lins", "SP", 2), par("lins", "sp", 1)],
    ).map((e) => e.path);
    expect(caminhos).toContain("/buscar/sp/lins");
  });

  it("par com UF ou slug fora do formato, ou contagem estranha, não conta para a cidade", () => {
    const caminhos = buildMarketplaceSitemapEntries(
      [],
      [
        par("lins", "sp", 2),
        par("lins", " SP", 5),
        par("Lins", "sp", 5),
        par("tupa", "sp", Number.NaN),
        par("tupa", "sp", -3),
        par("tupa", "sp", 2.5),
      ],
    ).map((e) => e.path);
    expect(caminhos).not.toContain("/buscar/sp/lins");
    expect(caminhos).not.toContain("/buscar/sp/tupa");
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
