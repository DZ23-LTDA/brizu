import { MARCA } from "@/lib/infra/marca";
import { PLAN_TIERS, STRIPE_CATALOG } from "@/data/stripe-catalog";

export type PublicBrandKey = "barber" | "beauty";

export type PublicBrandSeo = {
  key: PublicBrandKey;
  name: string;
  origin: string;
  audience: string;
  description: string;
  tone: string;
  logoPath: string;
};

export const PUBLIC_BRANDS: Record<PublicBrandKey, PublicBrandSeo> = {
  barber: {
    key: "barber",
    // Brizu: a chave "barber" ficou por compatibilidade; o conteúdo é o do Brizu.
    name: "Brizu",
    origin: MARCA.origem,
    audience: "Salões, barbearias, estética, unhas, tattoo, massagem e terapias",
    description:
      "Agenda, clientes, WhatsApp, financeiro e vitrine para negócios de beleza, estética e bem-estar com atendimento individual e hora marcada.",
    tone: "Acolhedor, claro e prático.",
    logoPath: "/brand/icon-512.png",
  },
  beauty: {
    key: "beauty",
    name: "DZ23 Beleza",
    origin: "https://dz23beleza.com.br",
    audience: "Salões de beleza, clínicas de estética e profissionais de beleza",
    description:
      "SaaS de gestão para negócios de beleza, com agenda, operação financeira e split de pagamentos.",
    tone: "Elegante, sofisticado e orientado à experiência do cliente.",
    logoPath: "/brand/icon-512.png",
  },
};

export function resolvePublicBrand(
  originOrHostname: string | undefined,
  fallback: PublicBrandKey,
): PublicBrandSeo {
  if (!originOrHostname) return PUBLIC_BRANDS[fallback];
  try {
    const hostname = originOrHostname.includes("://")
      ? new URL(originOrHostname).hostname
      : originOrHostname.split(":")[0];
    return hostname?.toLowerCase().includes("dz23beleza")
      ? PUBLIC_BRANDS.beauty
      : PUBLIC_BRANDS.barber;
  } catch {
    return PUBLIC_BRANDS[fallback];
  }
}

/**
 * Ofertas dos planos em UMA unidade: o preço mensal (o mesmo da faixa anunciada
 * em /planos), da fonte única de preços (src/data/stripe-catalog.ts). Os ciclos
 * semestral e anual são o total do período e não entram aqui, para a faixa de
 * preço não misturar unidades. Sem `availability`: a contratação depende do
 * checkout, que só abre com os preços conferidos na Stripe.
 */
export function ofertasDosPlanos(origin: string) {
  return PLAN_TIERS.map((tier) => {
    const plano = STRIPE_CATALOG[tier];
    const preco = (plano.prices.monthly.amountCents / 100).toFixed(2);
    return {
      "@type": "Offer",
      name: `Plano ${plano.label} — mensal`,
      price: preco,
      priceCurrency: "BRL",
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: preco,
        priceCurrency: "BRL",
        unitText: "por mês",
        billingDuration: { "@type": "QuantitativeValue", value: 1, unitCode: "MON" },
      },
      url: `${origin}/planos`,
    };
  });
}

/**
 * Preços, funcionalidades e contato abaixo são do BRIZU (catálogo e MARCA). A
 * outra marca do arquivo (DZ23 Beleza) nunca recebe esses dados.
 */
function ehBrizu(brand: PublicBrandSeo): boolean {
  return brand.key === "barber" && brand.origin === MARCA.origem;
}

export function softwareApplicationJsonLd(brand: PublicBrandSeo) {
  const brizu = ehBrizu(brand);
  const ofertas = brizu ? ofertasDosPlanos(brand.origin) : [];
  const valores = ofertas.map((o) => Number(o.price));
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "@id": `${brand.origin}/#software`,
    name: brand.name,
    url: brand.origin,
    description: brand.description,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    inLanguage: "pt-BR",
    audience: { "@type": "BusinessAudience", audienceType: brand.audience },
    featureList: brizu
      ? [
          "Agenda online por profissional",
          "Link de agendamento para clientes",
          "Lembretes e confirmações automáticas no WhatsApp",
          // a Sofia agendando pelo WhatsApp só volta a ser anunciada depois do I1
          "Sinal via PIX contra falta",
          "Cadastro de clientes (CRM)",
          "Caixa, financeiro e comissões",
          "Pagamento online por PIX e cartão",
          "Split de pagamentos",
          "Página pública da empresa no marketplace Brizu",
        ]
      : [
          "Agenda de atendimentos",
          "Gestão financeira",
          "Split de pagamentos",
          "Gestão de clientes",
        ],
    ...(brizu
      ? {
          offers: {
            "@type": "AggregateOffer",
            priceCurrency: "BRL",
            lowPrice: Math.min(...valores).toFixed(2),
            highPrice: Math.max(...valores).toFixed(2),
            offerCount: ofertas.length,
            offers: ofertas,
          },
        }
      : {}),
    publisher: { "@id": `${brand.origin}/#organization` },
  };
}

export function organizationJsonLd(brand: PublicBrandSeo) {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${brand.origin}/#organization`,
    name: brand.name,
    url: brand.origin,
    logo: {
      "@type": "ImageObject",
      url: `${brand.origin}${brand.logoPath}`,
    },
    description: brand.description,
    ...(ehBrizu(brand)
      ? {
          email: MARCA.emailContato,
          // Só cidade e estado: o endereço completo da sede não é ponto de atendimento.
          address: {
            "@type": "PostalAddress",
            addressLocality: "Águas Lindas de Goiás",
            addressRegion: "GO",
            addressCountry: "BR",
          },
          contactPoint: [
            {
              "@type": "ContactPoint",
              contactType: "customer support",
              telephone: `+${MARCA.whatsappSuporte}`,
              email: MARCA.emailContato,
              availableLanguage: ["pt-BR"],
              areaServed: "BR",
            },
          ],
          areaServed: { "@type": "Country", name: "Brasil" },
        }
      : {}),
  };
}

/**
 * Post do blog como `BlogPosting` (subtipo de Article próprio para blog). Campo
 * sem valor não vai: data nula sairia `null` no JSON-LD, inválido no
 * schema.org. A data de modificação cai na de publicação quando falta.
 */
export function articleJsonLd(input: {
  brand: PublicBrandSeo;
  headline: string;
  description: string;
  url: string;
  datePublished: string | null;
  dateModified: string | null;
  image?: string;
  authorName?: string | null;
}) {
  const publicado = input.datePublished || null;
  const modificado = input.dateModified || publicado;
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: input.headline,
    description: input.description,
    url: input.url,
    mainEntityOfPage: input.url,
    ...(publicado ? { datePublished: publicado } : {}),
    ...(modificado ? { dateModified: modificado } : {}),
    inLanguage: "pt-BR",
    ...(input.image ? { image: [input.image] } : {}),
    author: input.authorName
      ? { "@type": "Person", name: input.authorName }
      : { "@type": "Organization", name: input.brand.name, url: input.brand.origin },
    publisher: {
      "@type": "Organization",
      name: input.brand.name,
      url: input.brand.origin,
      logo: {
        "@type": "ImageObject",
        url: `${input.brand.origin}${input.brand.logoPath}`,
      },
    },
  };
}

/**
 * Trilha (BreadcrumbList) de uma página pública: posições 1..n e URL absoluta no
 * domínio canônico. `caminho` começa com "/".
 */
export function trilhaJsonLd(
  origem: string,
  itens: ReadonlyArray<{ nome: string; caminho: string }>,
) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: itens.map((it, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: it.nome,
      item: `${origem}${it.caminho}`,
    })),
  };
}
