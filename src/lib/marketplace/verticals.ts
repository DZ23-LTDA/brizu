/**
 * Definição das verticais do ecossistema DZ23.
 *
 * ORIGEM COMPARTILHADA com `dz23barber` e `dz23-beleza`. Nada confere que os
 * repositórios sigam iguais. Este arquivo mudou aqui depois da origem (último
 * ajuste, pelo histórico do git: 2026-12-17): não presuma igualdade; ao copiar
 * para lá, compare antes.
 * Os dois produtos rodam sobre a MESMA base, discriminada por
 * `shops.business_type`, então o marketplace é um núcleo só, parametrizado pela
 * vertical — e não duas implementações paralelas que divergem com o tempo.
 *
 * O que muda entre produtos vive aqui (tipos de negócio, rótulos, segmentos,
 * texto). O que é idêntico vive em `marketplace.functions.ts` e nos componentes
 * de `components/marketplace/`. A identidade visual NÃO é decidida aqui: vem dos
 * tokens de tema de cada repositório, e por isso os componentes compartilhados
 * usam apenas tokens semânticos (`primary`, `muted-foreground`, `border`) que
 * existem nos dois.
 */

/** Valores reais da coluna `shops.business_type`. */
export type BusinessType = "barbearia" | "salao" | "estetica";

export const ALL_BUSINESS_TYPES: readonly BusinessType[] = ["barbearia", "salao", "estetica"];

/**
 * business_type das lojas que rodam no motor de agenda do Brizu (todos os ramos
 * usam o mesmo motor). Filtro único das telas e funções que exigem esse motor.
 */
export const MOTOR_DE_AGENDA: BusinessType = "barbearia";

export type VerticalId = "barber" | "beauty" | "brizu";

/**
 * Segmento de serviço exibido como filtro.
 *
 * `match` são termos que aparecem de fato em `public_services.category`, um
 * campo de texto livre que cada loja preenche do seu jeito. A normalização é
 * heurística e está aqui, explícita, em vez de escondida numa query: um
 * segmento só aparece na interface quando existe loja com serviço que casa.
 * Nada é inventado — se ninguém cadastrou "cílios", o filtro não aparece.
 */
type MarketplaceSegment = {
  id: string;
  label: string;
  match: readonly string[];
  /** Termos que só casam como palavra inteira ("personal" não casa "personalizado"). */
  palavras?: readonly string[];
  /**
   * Aparece como chip de filtro na vitrine? Padrão: sim. `false` esconde só o chip:
   * o segmento continua casando categorias (rótulo no cartão da loja, busca por texto).
   */
  naVitrine?: boolean;
};

export type VerticalDef = {
  id: VerticalId;
  /** Tipos de negócio que ESTE produto opera. */
  businessTypes: readonly BusinessType[];
  productName: string;
  /** Rótulo da aba de negócio na faixa de público. */
  businessAudienceLabel: string;
  /** Rótulo da aba de cliente final. */
  clientAudienceLabel: string;
  /** Rota da área do cliente final. */
  clientRoute: string;
  /** Como chamar um estabelecimento no singular e no plural. */
  placeSingular: string;
  placePlural: string;
  /** Título e subtítulo da home do marketplace. */
  marketplaceTitle: string;
  marketplaceTitleAccent: string;
  marketplaceSubtitle: string;
  segments: readonly MarketplaceSegment[];
};

const BEAUTY_SEGMENTS: readonly MarketplaceSegment[] = [
  {
    id: "cabelo",
    label: "Cabelo",
    match: [
      "cabelo",
      "corte",
      "escova",
      "coloracao",
      "mechas",
      "hidratacao",
      "progressiva",
      "penteado",
    ],
  },
  {
    id: "unhas",
    label: "Unhas",
    match: ["unha", "manicure", "pedicure", "alongamento", "esmaltacao", "nail"],
  },
  {
    id: "cilios",
    label: "Cílios",
    match: ["cilio", "extensao de cilios", "lash", "volume russo", "fio a fio"],
  },
  {
    id: "sobrancelhas",
    label: "Sobrancelhas",
    match: ["sobrancelha", "brow", "design de sobrancelha", "henna", "micropigmentacao"],
  },
  {
    id: "estetica",
    label: "Estética",
    match: ["estetica", "facial", "corporal", "limpeza de pele", "peeling", "massagem", "drenagem"],
  },
  { id: "depilacao", label: "Depilação", match: ["depilacao", "cera", "laser"] },
  { id: "maquiagem", label: "Maquiagem", match: ["maquiagem", "make", "noiva"] },
] as const;

const BARBER_SEGMENTS: readonly MarketplaceSegment[] = [
  { id: "corte", label: "Corte", match: ["corte", "cabelo", "degrade", "social", "infantil"] },
  { id: "barba", label: "Barba", match: ["barba", "bigode", "navalha", "toalha quente"] },
  {
    id: "acabamento",
    label: "Acabamento",
    match: ["acabamento", "pezinho", "sobrancelha", "nariz", "orelha"],
  },
  {
    id: "quimica",
    label: "Química",
    match: ["quimica", "platinado", "descoloracao", "coloracao", "relaxamento", "progressiva"],
  },
  {
    id: "cuidados",
    label: "Cuidados",
    match: ["hidratacao", "limpeza de pele", "massagem", "spa", "estetica"],
  },
] as const;

/**
 * Brizu: um produto só para todos os ramos (beleza, estética e bem-estar com atendimento
 * individual; academia, aulas e cursos ficam no cadastro, fora da vitrine). Os segmentos juntam os das duas verticais antigas e acrescentam os
 * ramos novos; continuam casando só com categorias de serviço que existem de fato.
 */
const BRIZU_SEGMENTS: readonly MarketplaceSegment[] = [
  ...BEAUTY_SEGMENTS.filter((s) => s.id !== "cabelo"),
  {
    id: "cabelo",
    label: "Cabelo e barba",
    match: [
      "cabelo",
      "corte",
      "escova",
      "coloracao",
      "mechas",
      "hidratacao",
      "progressiva",
      "penteado",
      "degrade",
      "barba",
      "bigode",
      "navalha",
    ],
  },
  { id: "tattoo", label: "Tattoo e piercing", match: ["tattoo", "tatuagem", "piercing"] },
  { id: "podologia", label: "Podologia", match: ["podologia", "podolog", "unha encravada"] },
  {
    id: "academia",
    label: "Pilates e personal",
    match: [],
    palavras: ["pilates", "personal", "personal trainer", "treino individual"],
    naVitrine: false,
  },
  {
    id: "aulas",
    label: "Aulas",
    match: ["danca", "luta", "jiu", "muay", "boxe", "meditacao", "hidroginastica", "natacao"],
    naVitrine: false,
  },
  {
    id: "terapias",
    label: "Terapias integrativas",
    match: ["reiki", "acupuntura", "terapia", "aromaterapia", "reflexologia", "quiropraxia"],
  },
  {
    id: "cursos",
    label: "Cursos",
    match: ["curso", "workshop", "aula de", "formacao"],
    naVitrine: false,
  },
];

export const VERTICALS: Record<VerticalId, VerticalDef> = {
  barber: {
    id: "barber",
    businessTypes: ["barbearia"],
    productName: "Brizu",
    businessAudienceLabel: "Sou Barbearia",
    clientAudienceLabel: "Agendar agora",
    clientRoute: "/sou-cliente",
    placeSingular: "barbearia",
    placePlural: "barbearias",
    marketplaceTitle: "Encontre a melhor",
    marketplaceTitleAccent: "Barbearia",
    marketplaceSubtitle: "Explore as barbearias da sua região e agende online em segundos.",
    segments: BARBER_SEGMENTS,
  },
  beauty: {
    id: "beauty",
    businessTypes: ["salao", "estetica"],
    productName: "DZ23 Beleza",
    businessAudienceLabel: "Sou Salão ou Profissional",
    clientAudienceLabel: "Sou Cliente",
    clientRoute: "/sou-cliente",
    placeSingular: "espaço de beleza",
    placePlural: "espaços de beleza",
    marketplaceTitle: "Encontre o seu",
    marketplaceTitleAccent: "Espaço de Beleza",
    marketplaceSubtitle:
      "Salões, estúdios e profissionais de cabelo, unhas, cílios, sobrancelhas e estética na sua região.",
    segments: BEAUTY_SEGMENTS,
  },
  brizu: {
    id: "brizu",
    // motor de regras herdado: toda empresa do Brizu é gravada com 'barbearia'
    // (o ramo de verdade fica em shops.ramos; ver src/lib/loja/ramos.ts)
    businessTypes: ["barbearia"],
    productName: "Brizu",
    businessAudienceLabel: "Sou empresa ou profissional",
    clientAudienceLabel: "Sou cliente",
    clientRoute: "/sou-cliente",
    placeSingular: "espaço",
    placePlural: "espaços",
    marketplaceTitle: "Encontre o seu",
    marketplaceTitleAccent: "lugar de beleza e bem-estar",
    marketplaceSubtitle:
      "Salões, barbearias, estética, unhas, tattoo, massagem e terapias na sua região, com hora marcada.",
    segments: BRIZU_SEGMENTS,
  },
};

/** Segmentos que viram chip de filtro na vitrine (os marcados `naVitrine: false` ficam de fora). */
export function segmentosNaVitrine(vertical: Pick<VerticalDef, "segments">): readonly {
  id: string;
  label: string;
}[] {
  return vertical.segments.filter((s) => s.naVitrine !== false);
}

/** Normaliza para comparação: minúsculas, sem acento, sem pontuação. */
export function normalizeTerm(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Slug de cidade usado nas URLs públicas. */
export function citySlug(value: string | null | undefined): string {
  return normalizeTerm(value).replace(/ +/g, "-");
}

/** Reconstrói um nome legível a partir do slug, quando não há loja para consultar. */
export function prettyFromSlug(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * A qual segmento pertence uma categoria de serviço.
 * Devolve `null` quando a categoria não casa com nenhum — nesse caso o serviço
 * continua aparecendo no perfil da loja, só não entra em nenhum filtro.
 */
export function segmentForCategory(
  vertical: VerticalDef,
  category: string | null | undefined,
): string | null {
  const needle = normalizeTerm(category);
  if (!needle) return null;
  for (const segment of vertical.segments) {
    for (const term of segment.match) {
      if (needle.includes(term)) return segment.id;
    }
    // palavra inteira: o texto normalizado só tem letras, números e espaços
    for (const term of segment.palavras ?? []) {
      if (` ${needle} `.includes(` ${term} `)) return segment.id;
    }
  }
  return null;
}

/** `true` se o tipo de negócio pertence a esta vertical. */
export function belongsToVertical(
  vertical: VerticalDef,
  businessType: string | null | undefined,
): boolean {
  return vertical.businessTypes.includes(businessType as BusinessType);
}
