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
 * respectivamente mensal/semestral/anual. Os Price IDs abaixo ainda são os IDs
 * antigos e o checkout deve falhar fechado até serem substituídos pelos novos IDs
 * que tenham exatamente estes valores na Stripe.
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
    productId: "prod_V66VVpYLHqrQpz",
    prices: {
      monthly: { priceId: "price_1U5uIkFjgm63X9Z4jhtEIWJJ", amountCents: 7990 },
      sixMonth: { priceId: "price_1U5uIkFjgm63X9Z4tsFQWv6Z", amountCents: 40749 },
      annual: { priceId: "price_1U5uIkFjgm63X9Z4lfflqs1k", amountCents: 67116 },
    },
  },
  pro: {
    tier: "pro",
    label: "2 a 5 Profissionais",
    productId: "prod_V672BOkgRtUumU",
    prices: {
      monthly: { priceId: "price_1U5uoXFjgm63X9Z4Si4XGIPA", amountCents: 10990 },
      sixMonth: { priceId: "price_1U5uoXFjgm63X9Z4n4Wc177f", amountCents: 56049 },
      annual: { priceId: "price_1U5uoXFjgm63X9Z4zbLlR7uu", amountCents: 92316 },
    },
  },
  premium: {
    tier: "premium",
    label: "6 a 15 Profissionais",
    productId: "prod_V674d2To55hpNj",
    prices: {
      monthly: { priceId: "price_1U5uq0Fjgm63X9Z48R9SqkNR", amountCents: 16450 },
      sixMonth: { priceId: "price_1U5uq0Fjgm63X9Z4foNplpdr", amountCents: 83895 },
      annual: { priceId: "price_1U5uqyFjgm63X9Z4DdIBAHet", amountCents: 138180 },
    },
  },
  enterprise: {
    tier: "enterprise",
    label: "+15 Profissionais",
    productId: "prod_V677GeTYzDsJTW",
    prices: {
      monthly: { priceId: "price_1U5utEFjgm63X9Z4dge29G8b", amountCents: 21990 },
      sixMonth: { priceId: "price_1U5utEFjgm63X9Z40j01V8Eq", amountCents: 112149 },
      annual: { priceId: "price_1U5utEFjgm63X9Z4m6eAfZQg", amountCents: 184716 },
    },
  },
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
