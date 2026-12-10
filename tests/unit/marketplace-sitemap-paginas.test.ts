import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * TEC-16: as cidades do sitemap saem de TODAS as lojas elegíveis, lidas em
 * páginas por chave (id depois do último lido) até o fim. Um limite fixo cortava
 * cidades em silêncio; página que falha derruba o sitemap (a rota responde 503),
 * nunca o deixa pela metade.
 */

type Chamada = { tabela: string; filtros: string[]; depoisDe?: string; quantas?: number };
const chamadas: Chamada[] = [];
/** lojas da vitrine em ordem de id; erroNaChamada = número da leitura de lojas que falha */
let lojas: Array<{ id: string; city_slug: string; state: string; updated_at: null }> = [];
let erroNaChamada: number | null = null;

/** Índice da primeira loja com id maior que `depois` (lojas em ordem de id). */
function primeiroDepois(depois: string): number {
  let baixo = 0;
  let alto = lojas.length;
  while (baixo < alto) {
    const meio = (baixo + alto) >> 1;
    if (lojas[meio]!.id > depois) alto = meio;
    else baixo = meio + 1;
  }
  return baixo;
}

function consulta(tabela: string) {
  const c: Chamada = { tabela, filtros: [] };
  chamadas.push(c);
  const q = {
    select: () => q,
    in: (col: string) => (c.filtros.push(`in:${col}`), q),
    eq: (col: string) => (c.filtros.push(`eq:${col}`), q),
    not: (col: string) => (c.filtros.push(`not:${col}`), q),
    gt: (col: string, valor: string) => (c.filtros.push(`gt:${col}`), (c.depoisDe = valor), q),
    order: (col: string) => (c.filtros.push(`order:${col}`), q),
    limit: (n: number) => {
      if (tabela !== "marketplace_shops") {
        return Promise.resolve({ data: [{ slug: "loja-a", updated_at: null }], error: null });
      }
      c.quantas = n;
      const ordem = chamadas.filter((x) => x.tabela === "marketplace_shops").length;
      if (ordem === erroNaChamada)
        return Promise.resolve({ data: null, error: { message: "fora" } });
      // a lista está em ordem de id: busca binária do primeiro id depois do último
      // lido (um filter na lista inteira a cada página custava ~20 milhões de
      // comparações no teste do teto e estourava o limite em máquina carregada)
      const inicio = c.depoisDe ? primeiroDepois(c.depoisDe) : 0;
      return Promise.resolve({ data: lojas.slice(inicio, inicio + n), error: null });
    },
  };
  return q;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (tabela: string) => consulta(tabela) },
}));

const loja = (i: number, cidade = "sao-paulo") => ({
  id: String(i).padStart(7, "0"),
  city_slug: cidade,
  state: "SP",
  updated_at: null,
});

describe("sitemap: cidades de todas as lojas, lidas por chave (TEC-16)", () => {
  beforeEach(() => {
    chamadas.length = 0;
    erroNaChamada = null;
  });

  it("uma cidade que só aparece na terceira página entra no sitemap", async () => {
    const { marketplaceSitemapEntries, PAGINA_DOS_LUGARES: P } =
      await import("@/lib/marketplace/sitemap");
    // três lojas de Registro, todas na terceira página: o mínimo para a cidade (G4)
    lojas = [
      ...Array.from({ length: 2 * P }, (_, i) => loja(i)),
      loja(2 * P, "registro"),
      loja(2 * P + 1, "registro"),
      loja(2 * P + 2, "registro"),
    ];
    const caminhos = (await marketplaceSitemapEntries()).map((e) => e.path);
    expect(caminhos).toContain("/buscar/sp/registro");
    expect(caminhos).toContain("/buscar/sp/sao-paulo");
    expect(caminhos).toContain("/loja-a");

    const lugares = chamadas.filter((c) => c.tabela === "marketplace_shops");
    // cada página começa depois do último id da anterior
    expect(lugares.map((c) => c.depoisDe)).toEqual([undefined, loja(P - 1).id, loja(2 * P - 1).id]);
    // as condições da listagem da página, ordem estável e SEM seo_indexable
    expect(lugares[0]?.filtros).toEqual(
      expect.arrayContaining([
        "in:business_type",
        "not:slug",
        "not:name",
        "not:city_slug",
        "order:id",
      ]),
    );
    expect(lugares[0]?.filtros).not.toContain("eq:seo_indexable");
    // perfis do catálogo: só os indexáveis E publicados (sem página, 404; G4)
    const perfis = chamadas.find((c) => c.tabela === "barber_catalog_profiles_scoped");
    expect(perfis?.filtros).toEqual(
      expect.arrayContaining(["eq:seo_indexable", "eq:published", "not:slug"]),
    );
  });

  it("no teto, com a última página cheia, só falha se ainda houver loja", async () => {
    const {
      marketplaceSitemapEntries,
      PAGINA_DOS_LUGARES: P,
      MAXIMO_DE_PAGINAS: M,
    } = await import("@/lib/marketplace/sitemap");
    lojas = Array.from({ length: P * M }, (_, i) => loja(i));
    await expect(marketplaceSitemapEntries()).resolves.toBeDefined();

    chamadas.length = 0;
    lojas = Array.from({ length: P * M + 1 }, (_, i) => loja(i));
    await expect(marketplaceSitemapEntries()).rejects.toThrow(/teto/);
  });

  it("página de lojas que falha derruba o sitemap inteiro", async () => {
    const {
      marketplaceSitemapEntries,
      FalhaAoMontarSitemap,
      PAGINA_DOS_LUGARES: P,
    } = await import("@/lib/marketplace/sitemap");
    lojas = Array.from({ length: 2 * P }, (_, i) => loja(i));
    erroNaChamada = 2;
    await expect(marketplaceSitemapEntries()).rejects.toBeInstanceOf(FalhaAoMontarSitemap);
  });
});
