/**
 * Entradas dinâmicas do sitemap.
 *
 * - Perfis (/<slug>): visão do catálogo, que aplica o quality gate; só perfis
 *   explicitamente marcados SEO_INDEXABLE.
 * - Páginas de cidade (/buscar/<uf>/<cidade>) e de UF (/sou-cliente/uf/<uf>):
 *   da MESMA visão e do MESMO slug que a página usa para listar
 *   (public.marketplace_shops e city_slug, TEC-16). Toda URL de lugar publicada
 *   lista ao menos um negócio elegível; um perfil de catálogo ainda não
 *   agendável não publica a cidade dele.
 */

import { CURRENT_VERTICAL } from "./current-vertical";
import { citySlug } from "./verticals";
import { slugReservado } from "@/lib/slugs-reservados";

export type SitemapEntry = {
  path: string;
  lastmod?: string;
  changefreq?: "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";
  priority?: string;
};

/** Perfil do catálogo (barber_catalog_profiles_scoped): publica /<slug>. */
export type MarketplaceSitemapRow = {
  slug: string | null;
  updated_at: string | null;
};

/** Loja elegível do marketplace (public.marketplace_shops): publica cidade e UF. */
export type MarketplaceLugarRow = {
  id?: string | null;
  city_slug: string | null;
  state: string | null;
  updated_at: string | null;
};

export function buildMarketplaceSitemapEntries(
  rows: MarketplaceSitemapRow[],
  lugares: MarketplaceLugarRow[] = [],
): SitemapEntry[] {
  const out: SitemapEntry[] = [];
  const seen = new Set<string>();

  const add = (entry: SitemapEntry) => {
    if (seen.has(entry.path)) return;
    seen.add(entry.path);
    out.push(entry);
  };

  for (const row of rows) {
    // nome reservado (cadastro antigo) cairia numa página fixa do site: fora
    if (!row.slug || slugReservado(row.slug)) continue;
    const lastmod = row.updated_at?.slice(0, 10);
    add({
      path: `/${row.slug}`,
      ...(lastmod ? { lastmod } : {}),
      changefreq: "weekly",
      priority: "0.7",
    });
  }

  for (const row of lugares) {
    // A página de UF compara o estado sem cortar espaços (ilike "sp"): só UF
    // gravada exatamente com duas letras publica URL, para a URL abrir com a loja.
    if (!row.state || !/^[A-Za-z]{2}$/.test(row.state)) continue;
    const state = row.state.toLowerCase();
    const lastmod = row.updated_at?.slice(0, 10);
    add({
      path: `/sou-cliente/uf/${state}`,
      ...(lastmod ? { lastmod } : {}),
      changefreq: "weekly",
      priority: "0.6",
    });
    // o slug do banco é o que a página filtra; citySlug() só confere o formato
    const city = row.city_slug ?? "";
    if (city && citySlug(city) === city) {
      add({
        path: `/buscar/${state}/${city}`,
        ...(lastmod ? { lastmod } : {}),
        changefreq: "weekly",
        priority: "0.7",
      });
    }
  }

  return out;
}

/** O sitemap não sai pela metade: leitura que falha vira erro (a rota responde 503). */
export class FalhaAoMontarSitemap extends Error {
  constructor(parte: string) {
    super(`sitemap: falha ao ler ${parte}`);
    this.name = "FalhaAoMontarSitemap";
  }
}

export async function marketplaceSitemapEntries(): Promise<SitemapEntry[]> {
  const { supabase } = await import("@/integrations/supabase/client");

  const [perfis, lugares] = await Promise.all([
    supabase
      .from("barber_catalog_profiles_scoped")
      .select("slug,updated_at")
      .eq("seo_indexable", true)
      .not("slug", "is", null)
      .order("slug")
      .limit(5000),
    lojasDosLugares(supabase),
  ]);

  if (perfis.error || !perfis.data) throw new FalhaAoMontarSitemap("os perfis");

  return buildMarketplaceSitemapEntries(perfis.data as unknown as MarketplaceSitemapRow[], lugares);
}

// abaixo do max-rows padrão do PostgREST (1000), para a página nunca vir cortada
// pelo servidor e ser lida como a última
export const PAGINA_DOS_LUGARES = 500;
export const MAXIMO_DE_PAGINAS = 200;

/**
 * Todas as lojas elegíveis da vitrine, para publicar cidades e UFs: as mesmas
 * condições da listagem da página (tipo de negócio do produto, slug, nome e id;
 * a visão já aplica a elegibilidade). Sem filtro de seo_indexable: a página da
 * cidade é indexável sempre que lista um negócio, e a coluna nasce falsa em toda
 * loja. Lê em páginas ordenadas por id até o fim (um limite fixo cortaria cidades
 * em silêncio); página que falha derruba o sitemap inteiro (503).
 */
async function lojasDosLugares(
  supabase: (typeof import("@/integrations/supabase/client"))["supabase"],
): Promise<MarketplaceLugarRow[]> {
  const pagina = async (depoisDe: string | null, quantas: number) => {
    let q = supabase
      .from("marketplace_shops")
      .select("id,city_slug,state,updated_at")
      .in("business_type", [...CURRENT_VERTICAL.businessTypes])
      .not("slug", "is", null)
      .not("name", "is", null)
      .not("id", "is", null)
      .not("city_slug", "is", null);
    // por chave (id depois do último lido), não por posição: loja que entra ou
    // sai entre duas leituras não empurra outra para fora da página seguinte
    if (depoisDe) q = q.gt("id", depoisDe);
    const { data, error } = await q.order("id").limit(quantas);
    if (error || !data) throw new FalhaAoMontarSitemap("as cidades");
    return data as MarketplaceLugarRow[];
  };

  const linhas: MarketplaceLugarRow[] = [];
  let ultimo: string | null = null;
  for (let n = 0; n < MAXIMO_DE_PAGINAS; n++) {
    const dados = await pagina(ultimo, PAGINA_DOS_LUGARES);
    linhas.push(...dados);
    if (dados.length < PAGINA_DOS_LUGARES) return linhas;
    ultimo = dados[dados.length - 1]?.id ?? null;
  }
  // teto atingido com a última página cheia: só falha se ainda houver loja
  if ((await pagina(ultimo, 1)).length === 0) return linhas;
  throw new FalhaAoMontarSitemap("as cidades (acima do teto de páginas)");
}

/** Serializa as entradas no XML do protocolo de sitemap. */
export function renderSitemapXml(baseUrl: string, entries: SitemapEntry[]): string {
  const urls = entries.map((e) =>
    [
      "  <url>",
      `    <loc>${baseUrl}${e.path}</loc>`,
      e.lastmod ? `    <lastmod>${e.lastmod}</lastmod>` : null,
      e.changefreq ? `    <changefreq>${e.changefreq}</changefreq>` : null,
      e.priority ? `    <priority>${e.priority}</priority>` : null,
      "  </url>",
    ]
      .filter(Boolean)
      .join("\n"),
  );

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
  ].join("\n");
}
