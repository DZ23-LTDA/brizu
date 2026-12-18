import { jsonLdSeguro } from "@/lib/conteudo/seo";
import type { MarketplaceShop, MarketplaceShopProfile } from "./marketplace.functions";

/**
 * Dados estruturados (schema.org) das páginas públicas do marketplace.
 *
 * ORIGEM COMPARTILHADA com `dz23barber` e `dz23-beleza`. Nada confere que os
 * repositórios sigam iguais. Este arquivo mudou aqui depois da origem (último
 * ajuste, pelo histórico do git: 2026-12-15): não presuma igualdade; ao copiar
 * para lá, compare antes.
 *
 * O `ItemList` das páginas de cidade existia só no DZ23 Barber, escrito à mão
 * dentro do arquivo de rota. Extraído para cá, os dois produtos ganham o mesmo
 * tratamento — e o `LocalBusiness` do perfil, que não existia em nenhum dos
 * dois, passa a valer para ambos.
 *
 * Só entram campos públicos. Telefone e endereço aparecem porque o próprio
 * lojista os publica no marketplace; nada de cliente final é exposto.
 */

export type JsonLd = Record<string, unknown>;

export function shopListJsonLd(opts: {
  name: string;
  origin: string;
  shops: MarketplaceShop[];
  limit?: number;
}): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: opts.name,
    numberOfItems: opts.shops.length,
    itemListElement: opts.shops.slice(0, opts.limit ?? 20).map((s, i) => ({
      "@type": "ListItem",
      position: i + 1,
      url: `${opts.origin}/${s.slug}`,
      name: s.name,
    })),
  };
}

export function shopProfileJsonLd(opts: { shop: MarketplaceShopProfile; origin: string }): JsonLd {
  const { shop, origin } = opts;
  const jsonLd: JsonLd = {
    "@context": "https://schema.org",
    // BarberShop is a schema.org LocalBusiness subtype and describes this
    // vertical more precisely than the generic HealthAndBeautyBusiness.
    "@type": "BarberShop",
    name: shop.name,
    url: `${origin}/${shop.slug}`,
  };

  if (shop.logo_url) jsonLd["image"] = shop.cover_url ?? shop.logo_url;
  if (shop.phone) jsonLd["telephone"] = shop.phone;

  if (shop.address ?? shop.city) {
    jsonLd["address"] = {
      "@type": "PostalAddress",
      ...(shop.address ? { streetAddress: shop.address } : {}),
      ...(shop.city ? { addressLocality: shop.city } : {}),
      ...(shop.state ? { addressRegion: shop.state.toUpperCase() } : {}),
      addressCountry: "BR",
    };
  }

  if (shop.latitude != null && shop.longitude != null) {
    jsonLd["geo"] = {
      "@type": "GeoCoordinates",
      latitude: shop.latitude,
      longitude: shop.longitude,
    };
  }

  /*
   * `aggregateRating` só é declarado quando existe avaliação de verdade.
   * Publicar nota 0 com 0 avaliações é dado falso em rich snippet e o Google
   * trata como spam estrutural — além de ser mentira sobre o lojista.
   */
  if (shop.reviews_count > 0) {
    jsonLd["aggregateRating"] = {
      "@type": "AggregateRating",
      ratingValue: Number(shop.avg_rating.toFixed(1)),
      reviewCount: shop.reviews_count,
      bestRating: 5,
      worstRating: 1,
    };
  }

  if (shop.services.length > 0) {
    jsonLd["hasOfferCatalog"] = {
      "@type": "OfferCatalog",
      name: "Serviços",
      itemListElement: shop.services.slice(0, 30).map((s) => ({
        "@type": "Offer",
        itemOffered: { "@type": "Service", name: s.name },
        ...(s.price != null ? { price: (s.price / 100).toFixed(2), priceCurrency: "BRL" } : {}),
      })),
    };
  }

  return jsonLd;
}

/** Bloco `<script type="application/ld+json">` pronto para `head().scripts`. */
export function jsonLdScript(data: JsonLd) {
  return { type: "application/ld+json", children: jsonLdSeguro(data) };
}
