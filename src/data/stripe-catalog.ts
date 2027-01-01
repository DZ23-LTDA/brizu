/**
 * DZ23 — Catálogo canônico de planos na Stripe.
 *
 * FONTE ÚNICA DE VERDADE de preço e identificador de Price, compartilhada por
 * DZ23 Barber e DZ23 Beleza. Os dois produtos vendem o mesmo SaaS, no mesmo
 * preço, usando os MESMOS `price_id` da Stripe.
 *
 * Este arquivo deve ser byte-idêntico nos dois repositórios
 * (`dz23barber` e `dz23-beleza`). O teste `tests/unit/stripe-catalog.test.ts`
 * valida a consistência interna; qualquer divergência entre os repos é bug.
 *
 * SEGURANÇA
 *  - `price_id` e `product_id` da Stripe NÃO são segredos: são identificadores
 *    públicos, usados no cliente apenas para escolher o plano.
 *  - O valor cobrado NUNCA é decidido pelo navegador. O servidor valida o
 *    `priceId` recebido contra este catálogo (allow-list) e a Stripe é a
 *    autoridade final sobre o valor efetivamente cobrado.
 *  - `amountCents` aqui existe para exibição e para conferência automatizada;
 *    divergência com a Stripe deve falhar o checkout, não "corrigir" o preço.
 *
 * CATÁLOGO COMERCIAL APROVADO (nov/2026): os quatro planos usam os mesmos valores
 * do Core: R$ 79,90/R$ 407,49/R$ 671,16; R$ 109,90/R$ 560,49/R$ 923,16;
 * R$ 164,50/R$ 838,95/R$ 1.381,80; R$ 219,90/R$ 1.121,49/R$ 1.847,16,
 * respectivamente mensal/semestral/anual. Os Price IDs abaixo são os do catálogo
 * aprovado (TEC-13, conferidos por leitura na conta Stripe em 06/12/2026). Os IDs
 * antigos ficam só em `LEGACY_PRICE_IDS`, para reconhecer eventos e renovações
 * históricas; o checkout novo NUNCA os aceita (não estão em `ALLOWED_PRICE_IDS`).
 */

export type PlanTier = "starter" | "pro" | "premium" | "enterprise";

/** Ciclos de cobrança oferecidos nos dois sites. */
export type BillingCycle = "monthly" | "sixMonth" | "annual";

export interface StripePriceRef {
  /** `price_id` da Stripe (público, não é segredo). */
  priceId: string;
  /** Valor esperado em centavos de BRL — usado para exibição e conferência. */
  amountCents: number;
}

export interface StripeProductRef {
  tier: PlanTier;
  /** Nome comercial exibido nos dois sites. */
  label: string;
  /** `product_id` da Stripe. */
  productId: string;
  prices: Record<BillingCycle, StripePriceRef>;
}

export const STRIPE_CATALOG: Record<PlanTier, StripeProductRef> = {
  starter: {
    tier: "starter",
    label: "1 Profissional",
    productId: "prod_VgA86crWlcyxtd",
    prices: {
      monthly: { priceId: "price_1UenoUFjgm63X9Z46NxPyDot", amountCents: 7990 },
      sixMonth: { priceId: "price_1UenoUFjgm63X9Z4mLcGOblR", amountCents: 40749 },
      annual: { priceId: "price_1UenoUFjgm63X9Z4RpyNNvcv", amountCents: 67116 },
    },
  },
  pro: {
    tier: "pro",
    label: "2 a 5 Profissionais",
    productId: "prod_VgADdIsbz1HF9a",
    prices: {
      monthly: { priceId: "price_1UenslFjgm63X9Z40vpyY8lT", amountCents: 10990 },
      sixMonth: { priceId: "price_1UenslFjgm63X9Z4VXreWhev", amountCents: 56049 },
      annual: { priceId: "price_1UenslFjgm63X9Z4lapSbwzP", amountCents: 92316 },
    },
  },
  premium: {
    tier: "premium",
    label: "6 a 15 Profissionais",
    productId: "prod_VgAGo8cav9aMCl",
    prices: {
      monthly: { priceId: "price_1UenvbFjgm63X9Z4wRe6uihg", amountCents: 16450 },
      sixMonth: { priceId: "price_1UenvbFjgm63X9Z4X7oxuQjp", amountCents: 83895 },
      annual: { priceId: "price_1UenvbFjgm63X9Z4aYwsFA6h", amountCents: 138180 },
    },
  },
  enterprise: {
    tier: "enterprise",
    label: "+15 Profissionais",
    productId: "prod_VgAIyOkWWEgeaB",
    prices: {
      monthly: { priceId: "price_1UenyJFjgm63X9Z44fI7Q7ln", amountCents: 21990 },
      sixMonth: { priceId: "price_1UenyJFjgm63X9Z4E79h4l8a", amountCents: 112149 },
      annual: { priceId: "price_1UenyJFjgm63X9Z48iZ3hdcx", amountCents: 184716 },
    },
  },
};

/**
 * Price IDs ANTIGOS (antes do catálogo aprovado em nov/2026). Só reconhecimento:
 * webhooks e renovações históricas resolvem tier/ciclo por aqui. Não entram na
 * allow-list do checkout: venda nova só com os IDs de `STRIPE_CATALOG`.
 */
export const LEGACY_PRICE_IDS: Readonly<Record<string, { tier: PlanTier; cycle: BillingCycle }>> = {
  price_1U5uIkFjgm63X9Z4jhtEIWJJ: { tier: "starter", cycle: "monthly" },
  price_1U5uIkFjgm63X9Z4tsFQWv6Z: { tier: "starter", cycle: "sixMonth" },
  price_1U5uIkFjgm63X9Z4lfflqs1k: { tier: "starter", cycle: "annual" },
  price_1U5uoXFjgm63X9Z4Si4XGIPA: { tier: "pro", cycle: "monthly" },
  price_1U5uoXFjgm63X9Z4n4Wc177f: { tier: "pro", cycle: "sixMonth" },
  price_1U5uoXFjgm63X9Z4zbLlR7uu: { tier: "pro", cycle: "annual" },
  price_1U5uq0Fjgm63X9Z48R9SqkNR: { tier: "premium", cycle: "monthly" },
  price_1U5uq0Fjgm63X9Z4foNplpdr: { tier: "premium", cycle: "sixMonth" },
  price_1U5uqyFjgm63X9Z4DdIBAHet: { tier: "premium", cycle: "annual" },
  price_1U5utEFjgm63X9Z4dge29G8b: { tier: "enterprise", cycle: "monthly" },
  price_1U5utEFjgm63X9Z40j01V8Eq: { tier: "enterprise", cycle: "sixMonth" },
  price_1U5utEFjgm63X9Z4m6eAfZQg: { tier: "enterprise", cycle: "annual" },
};

export const PLAN_TIERS: PlanTier[] = ["starter", "pro", "premium", "enterprise"];
export const BILLING_CYCLES: BillingCycle[] = ["monthly", "sixMonth", "annual"];

/** Todos os `price_id` válidos — allow-list para validação no servidor. */
export const ALLOWED_PRICE_IDS: ReadonlySet<string> = new Set(
  PLAN_TIERS.flatMap((tier) => BILLING_CYCLES.map((c) => STRIPE_CATALOG[tier].prices[c].priceId)),
);

export function priceFor(tier: PlanTier, cycle: BillingCycle): StripePriceRef {
  return STRIPE_CATALOG[tier].prices[cycle];
}

/** Resolve tier+ciclo a partir de um `price_id` (usado ao reconciliar webhooks). */
export function resolvePriceId(
  priceId: string | null | undefined,
): { tier: PlanTier; cycle: BillingCycle } | null {
  if (!priceId) return null;
  for (const tier of PLAN_TIERS) {
    for (const cycle of BILLING_CYCLES) {
      if (STRIPE_CATALOG[tier].prices[cycle].priceId === priceId) return { tier, cycle };
    }
  }
  return null;
}

/**
 * Como `resolvePriceId`, mas reconhece também os IDs ANTIGOS. Só para LER
 * assinaturas e eventos históricos (webhook, estado da assinatura). Venda nova
 * nunca usa este: lá vale só o catálogo aprovado.
 */
export function resolverPrecoHistorico(
  priceId: string | null | undefined,
): { tier: PlanTier; cycle: BillingCycle } | null {
  if (!priceId) return null;
  const atual = resolvePriceId(priceId);
  if (atual) return atual;
  // só chaves próprias da tabela (nada de "__proto__", "toString"...)
  return Object.hasOwn(LEGACY_PRICE_IDS, priceId) ? LEGACY_PRICE_IDS[priceId] : null;
}

/** Recorrência que a Stripe precisa ter para cada ciclo vendido. */
export function recorrenciaDoCiclo(cycle: BillingCycle): {
  interval: "month" | "year";
  interval_count: number;
} {
  if (cycle === "monthly") return { interval: "month", interval_count: 1 };
  if (cycle === "sixMonth") return { interval: "month", interval_count: 6 };
  return { interval: "year", interval_count: 1 };
}

/** Valor equivalente por mês, em centavos, para comparação honesta entre ciclos. */
export function monthlyEquivalentCents(tier: PlanTier, cycle: BillingCycle): number {
  const months = cycle === "monthly" ? 1 : cycle === "sixMonth" ? 6 : 12;
  return Math.round(STRIPE_CATALOG[tier].prices[cycle].amountCents / months);
}

/**
 * Desconto real do ciclo em relação ao mensal (0–1), calculado dos valores reais.
 * Pode ser NEGATIVO quando o ciclo longo é mais caro (ver anomalia do premium).
 */
export function cycleDiscount(tier: PlanTier, cycle: BillingCycle): number {
  if (cycle === "monthly") return 0;
  const monthly = STRIPE_CATALOG[tier].prices.monthly.amountCents;
  return 1 - monthlyEquivalentCents(tier, cycle) / monthly;
}

/**
 * Percentual de desconto para exibir no selo da UI, ou `null` quando não há
 * desconto real. Nunca anunciamos economia que o cliente não vai receber.
 */
export function displayDiscountPercent(tier: PlanTier, cycle: BillingCycle): number | null {
  const d = cycleDiscount(tier, cycle);
  if (d <= 0.005) return null;
  return Math.round(d * 100);
}

/** Ciclos que hoje custam MAIS por mês que o mensal — anomalia a corrigir na Stripe. */
export function invertedCycles(): Array<{ tier: PlanTier; cycle: BillingCycle }> {
  const out: Array<{ tier: PlanTier; cycle: BillingCycle }> = [];
  for (const tier of PLAN_TIERS) {
    for (const cycle of BILLING_CYCLES) {
      if (cycle !== "monthly" && cycleDiscount(tier, cycle) < 0) out.push({ tier, cycle });
    }
  }
  return out;
}

/** Formata centavos de BRL em pt-BR. */
export function formatBRLCents(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
