/**
 * Entradas dinâmicas do catálogo Barber. A view aplica o quality gate e esta
 * consulta adiciona somente perfis explicitamente marcados SEO_INDEXABLE.
 */

import { citySlug } from "./verticals";
import { slugReservado } from "@/lib/slugs-reservados";

export type SitemapEntry = {
  path: string;
  lastmod?: string;
  changefreq?: "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";
  priority?: string;
};

export type MarketplaceSitemapRow = {
  slug: string | null;
  updated_at: string | null;
  city: string | null;
  state: string | null;
};

export function buildMarketplaceSitemapEntries(rows: MarketplaceSitemapRow[]): SitemapEntry[] {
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

    const state = row.state?.trim().toLowerCase();
    const city = citySlug(row.city);
    if (state) {
      add({
        path: `/sou-cliente/uf/${state}`,
        ...(lastmod ? { lastmod } : {}),
        changefreq: "weekly",
        priority: "0.6",
      });
    }
    if (state && city) {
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

export async function marketplaceSitemapEntries(): Promise<SitemapEntry[]> {
  const { supabase } = await import("@/integrations/supabase/client");

  const { data, error } = await supabase
    .from("barber_catalog_profiles_scoped" as never)
    .select("slug,updated_at,city,state" as never)
    .eq("seo_indexable" as never, true as never)
    .not("slug", "is", null)
    .limit(5000);

  if (error || !data) return [];

  return buildMarketplaceSitemapEntries(data as unknown as MarketplaceSitemapRow[]);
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
