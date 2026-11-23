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
    origin: "https://brizu.com.br",
    audience: "Salões, barbearias, estética, unhas, academias, pilates, terapias e cursos",
    description:
      "Agenda, clientes, WhatsApp, financeiro e vitrine para negócios de beleza, estética e bem-estar.",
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

export function softwareApplicationJsonLd(brand: PublicBrandSeo) {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: brand.name,
    url: brand.origin,
    description: brand.description,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    inLanguage: "pt-BR",
    audience: { "@type": "BusinessAudience", audienceType: brand.audience },
    featureList: [
      "Agenda de atendimentos",
      "Gestão financeira",
      "Split de pagamentos",
      "Gestão de clientes",
    ],
    publisher: {
      "@type": "Organization",
      name: brand.name,
      url: brand.origin,
      logo: `${brand.origin}${brand.logoPath}`,
    },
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
  };
}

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
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: input.headline,
    description: input.description,
    mainEntityOfPage: input.url,
    datePublished: input.datePublished,
    dateModified: input.dateModified ?? input.datePublished,
    inLanguage: "pt-BR",
    ...(input.image ? { image: [input.image] } : {}),
    author: input.authorName
      ? { "@type": "Person", name: input.authorName }
      : { "@type": "Organization", name: input.brand.name },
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
