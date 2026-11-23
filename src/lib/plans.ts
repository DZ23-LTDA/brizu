/**
 * @deprecated Use @/data/planos.ts as single source of truth.
 * This is a thin wrapper to avoid breaking existing imports.
 */
import { PLANS as DATA_PLANS } from "@/data/planos";
import { priceFor } from "@/data/stripe-catalog";

export type PlanTier = "starter" | "pro" | "premium" | "enterprise";

export interface PlanDef {
  id: PlanTier;
  name: string;
  monthlyAmount: number;
  sixMonthAmount: number;
  yearlyAmount: number;
  monthlyPriceId: string;
  yearlyPriceId: string;
  features: string[];
  limits: {
    professionals: number | "unlimited";
    aiSofia: boolean;
    loyalty: boolean;
    commissions: boolean;
    campaigns: boolean;
    multiUnit: boolean;
    bi: boolean;
  };
}

// Map the new PLANS array to the old Record format for compatibility
export const PLANS: Record<PlanTier, PlanDef> = DATA_PLANS.reduce(
  (acc, p) => {
    const tier = p.id as PlanTier;
    acc[tier] = {
      id: tier,
      name: p.name,
      monthlyAmount: p.monthlyPrice,
      sixMonthAmount: priceFor(tier, "sixMonth").amountCents / 100,
      yearlyAmount: p.monthlyPrice * 12 * (1 - p.yearlyDiscount),
      monthlyPriceId: `${tier}_monthly`,
      yearlyPriceId: `${tier}_yearly`,
      features: p.features.included,
      limits: {
        professionals:
          p.id === "starter" ? 1 : p.id === "pro" ? 5 : p.id === "premium" ? 15 : "unlimited",
        aiSofia: p.id !== "starter",
        loyalty: p.id !== "starter",
        commissions: p.id !== "starter",
        campaigns: p.id === "premium" || p.id === "enterprise",
        multiUnit: p.id === "enterprise",
        bi: p.id === "premium" || p.id === "enterprise",
      },
    };
    return acc;
  },
  {} as Record<PlanTier, PlanDef>,
);

export function tierFromPriceId(priceId: string | null | undefined): PlanTier | null {
  if (!priceId) return null;
  if (priceId.startsWith("starter")) return "starter";
  if (priceId.startsWith("pro")) return "pro";
  if (priceId.startsWith("premium")) return "premium";
  if (priceId.startsWith("enterprise")) return "enterprise";
  return null;
}

export function tierHasFeature(tier: PlanTier | null, feature: keyof PlanDef["limits"]): boolean {
  if (!tier) return false;
  const v = PLANS[tier].limits[feature];
  return v === true || v === "unlimited" || (typeof v === "number" && v > 0);
}
