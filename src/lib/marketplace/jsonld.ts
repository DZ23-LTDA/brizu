import { jsonLdSeguro } from "@/lib/conteudo/seo";
import type { MarketplaceShop } from "./marketplace.functions";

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
 * tratamento. O JSON-LD da página da empresa (tipo por ramo) mora em
 * src/lib/conteudo/seo-loja.ts.
 *
 * Só entram campos públicos; nada de cliente final é exposto.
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

/** Bloco `<script type="application/ld+json">` pronto para `head().scripts`. */
export function jsonLdScript(data: JsonLd) {
  return { type: "application/ld+json", children: jsonLdSeguro(data) };
}
