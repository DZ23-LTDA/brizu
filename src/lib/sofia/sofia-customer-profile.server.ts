// Sofia Sales Engine — Customer Profile Engine (PR-021)
//
// Builds an OBSERVABLE-ONLY commercial profile of a customer derived from data
// already loaded by the cognitive pipeline (briefing, turn cache, context).
//
// SAFETY CONTRACT (do not weaken without security review):
//  - Read-only. Does not change Sofia behavior, prompts, tools, or rules.
//  - Does not sell, recommend, or promote anything automatically.
//  - Never logs/traces PII: phone, email, name, messages, prompts, tokens, secrets.
//  - All heavy work is opt-in by passing already-loaded inputs — never issues
//    expensive queries itself.
//
// References:
// - docs/SOFIA_SALES_ENGINE.md
// - src/lib/sofia/sofia-briefing-builder.server.ts (data source contract)

import { diaDaSemana, diaNaLoja, horaNaLoja } from "@/lib/shop-clock";
import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";

export type CustomerType = "new" | "returning" | "loyal" | "inactive" | "vip_candidate" | "vip";

export type SalesProfile = "price_sensitive" | "premium" | "convenience" | "unknown";

export type RecommendationProfile =
  | "haircut_only"
  | "beard"
  | "combo"
  | "premium_services"
  | "products"
  | "unknown";

export type LtvBand = "low" | "mid" | "high" | "elite" | "unknown";

type CustomerPeriod = "morning" | "afternoon" | "evening" | "unknown";

export interface SofiaCustomerProfile {
  version: "v1";
  customer_type: CustomerType;
  first_visit: boolean;
  returning_customer: boolean;
  vip_candidate: boolean;
  loyalty_member: boolean;
  appointment_frequency: number; // visits / 90d (estimate)
  average_days_between_visits: number | null;
  preferred_professional: string | null;
  preferred_service: string | null;
  preferred_period: CustomerPeriod;
  preferred_weekday: number | null; // 0-6 (Sun-Sat)
  estimated_ltv_band: LtvBand;
  sales_profile: SalesProfile;
  recommendation_profile: RecommendationProfile;
  confidence: number; // 0..1
  updated_at: string;
}

export interface CustomerHistoryPoint {
  starts_at?: string | null;
  professional_id?: string | null;
  service_id?: string | null;
  service_name?: string | null;
  price?: number | null;
  status?: string | null;
}

interface BuildCustomerProfileInput {
  /** shops.timezone: dia e período preferidos são os do relógio da loja, não os do servidor. */
  fuso: string;
  history?: ReadonlyArray<CustomerHistoryPoint>;
  loyalty?: { active?: boolean; points?: number | null } | null;
  totalCompleted?: number | null;
  totalNoShows?: number | null;
  tracer?: SofiaTracer;
  /** Optional opaque scope, used only for trace tagging — never PII. */
  scope?: { shop_id?: string | null; thread_id?: string | null } | null;
}

const NOW = () => Date.now();
const DAY_MS = 86_400_000;

function safeDate(v?: string | null): number | null {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

function mode<T extends string | number>(values: ReadonlyArray<T | null | undefined>): T | null {
  const counts = new Map<T, number>();
  for (const v of values) {
    if (v == null) continue;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  let best: { k: T; n: number } | null = null;
  for (const [k, n] of counts) {
    if (!best || n > best.n) best = { k, n };
  }
  return best ? best.k : null;
}

function classifyPeriod(hour: number): CustomerPeriod {
  if (hour < 0 || hour > 23) return "unknown";
  if (hour < 12) return "morning";
  if (hour < 18) return "afternoon";
  return "evening";
}

function classifyLtv(visits: number, avgTicket: number): LtvBand {
  if (visits <= 0 || avgTicket <= 0) return "unknown";
  const ltv = visits * avgTicket;
  if (ltv >= 2000) return "elite";
  if (ltv >= 800) return "high";
  if (ltv >= 250) return "mid";
  return "low";
}

function classifyCustomerType(args: {
  visits: number;
  daysSinceLast: number | null;
  loyaltyMember: boolean;
  ltv: LtvBand;
}): { type: CustomerType; vipCandidate: boolean } {
  const { visits, daysSinceLast, loyaltyMember, ltv } = args;
  if (visits === 0) return { type: "new", vipCandidate: false };
  if (daysSinceLast != null && daysSinceLast > 180)
    return { type: "inactive", vipCandidate: false };
  const vipCandidate = ltv === "high" || (loyaltyMember && visits >= 8);
  if (ltv === "elite") return { type: "vip", vipCandidate: true };
  if (vipCandidate) return { type: "vip_candidate", vipCandidate: true };
  if (visits >= 5) return { type: "loyal", vipCandidate: false };
  return { type: "returning", vipCandidate: false };
}

function classifySalesProfile(avgTicket: number, ltv: LtvBand, visits: number): SalesProfile {
  if (visits === 0 || avgTicket <= 0) return "unknown";
  if (ltv === "elite" || avgTicket >= 120) return "premium";
  if (avgTicket <= 45) return "price_sensitive";
  if (visits >= 6) return "convenience";
  return "unknown";
}

function classifyRecommendationProfile(serviceNames: ReadonlyArray<string>): RecommendationProfile {
  if (serviceNames.length === 0) return "unknown";
  const lc = serviceNames.map((s) => s.toLowerCase());
  const hasBeard = lc.some((s) => s.includes("barba"));
  const hasHair = lc.some((s) => s.includes("corte") || s.includes("cabelo"));
  const hasCombo = lc.some((s) => s.includes("combo") || (hasBeard && hasHair));
  const hasPremium = lc.some(
    (s) => s.includes("premium") || s.includes("vip") || s.includes("spa") || s.includes("design"),
  );
  const hasProducts = lc.some(
    (s) => s.includes("pomada") || s.includes("produto") || s.includes("shampoo"),
  );
  if (hasPremium) return "premium_services";
  if (hasCombo) return "combo";
  if (hasProducts) return "products";
  if (hasBeard && !hasHair) return "beard";
  if (hasHair) return "haircut_only";
  return "unknown";
}

function computeConfidence(visits: number, hasHistory: boolean): number {
  if (!hasHistory) return 0;
  if (visits <= 0) return 0.1;
  if (visits >= 10) return 0.95;
  return Math.min(0.9, 0.2 + visits * 0.08);
}

/**
 * Build a customer profile from already-loaded inputs. Pure function — no I/O.
 * The result is observable-only and MUST NOT be used to mutate Sofia behavior
 * in PR-021. Future PRs may consume it to personalize recommendations.
 */
export function buildSofiaCustomerProfile(input: BuildCustomerProfileInput): SofiaCustomerProfile {
  const history = Array.isArray(input.history) ? input.history : [];
  const completed = history.filter((h) => (h.status ?? "completed") === "completed");
  const visits = Math.max(completed.length, input.totalCompleted ?? 0);

  const startTimes = completed
    .map((h) => safeDate(h.starts_at))
    .filter((t): t is number => t != null)
    .sort((a, b) => a - b);

  const lastVisit = startTimes.length ? startTimes[startTimes.length - 1] : null;
  const daysSinceLast = lastVisit != null ? Math.floor((NOW() - lastVisit) / DAY_MS) : null;

  let avgDaysBetween: number | null = null;
  if (startTimes.length >= 2) {
    let sum = 0;
    for (let i = 1; i < startTimes.length; i++) sum += startTimes[i] - startTimes[i - 1];
    avgDaysBetween = Math.round(sum / (startTimes.length - 1) / DAY_MS);
  }

  const windowStart = NOW() - 90 * DAY_MS;
  const recentVisits = startTimes.filter((t) => t >= windowStart).length;
  const frequency = Number((recentVisits / 90).toFixed(4));

  const prices = completed
    .map((h) => (typeof h.price === "number" ? h.price : null))
    .filter((p): p is number => p != null && p >= 0);
  const avgTicket = prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : 0;

  const preferredProfessional = mode(completed.map((h) => h.professional_id ?? null));
  const preferredService = mode(completed.map((h) => h.service_id ?? null));
  const preferredWeekday = mode(startTimes.map((t) => diaDaSemana(diaNaLoja(t, input.fuso))));
  const preferredPeriod = (() => {
    const hours = startTimes.map((t) => horaNaLoja(t, input.fuso));
    const buckets = hours.map((h) => classifyPeriod(h)).filter((p) => p !== "unknown");
    return (mode(buckets) ?? "unknown") as CustomerPeriod;
  })();

  const loyaltyMember = Boolean(input.loyalty?.active);
  const ltvBand = classifyLtv(visits, avgTicket);
  const { type, vipCandidate } = classifyCustomerType({
    visits,
    daysSinceLast,
    loyaltyMember,
    ltv: ltvBand,
  });
  const salesProfile = classifySalesProfile(avgTicket, ltvBand, visits);
  const recommendationProfile = classifyRecommendationProfile(
    completed.map((h) => h.service_name ?? "").filter((s) => s.length > 0),
  );
  const confidence = computeConfidence(visits, history.length > 0);

  const profile: SofiaCustomerProfile = {
    version: "v1",
    customer_type: type,
    first_visit: visits === 0,
    returning_customer: visits > 0,
    vip_candidate: vipCandidate,
    loyalty_member: loyaltyMember,
    appointment_frequency: frequency,
    average_days_between_visits: avgDaysBetween,
    preferred_professional: preferredProfessional,
    preferred_service: preferredService,
    preferred_period: preferredPeriod,
    preferred_weekday: preferredWeekday,
    estimated_ltv_band: ltvBand,
    sales_profile: salesProfile,
    recommendation_profile: recommendationProfile,
    confidence: Number(confidence.toFixed(2)),
    updated_at: new Date().toISOString(),
  };

  // Trace ONLY classification metadata — never raw history, IDs, or PII.
  const sourceSections: string[] = [];
  if (history.length > 0) sourceSections.push("history");
  if (input.loyalty) sourceSections.push("loyalty");
  if (input.totalCompleted != null) sourceSections.push("totals");

  input.tracer?.emit("customer_profile_built", {
    shop_id: input.scope?.shop_id ?? null,
    thread_id: input.scope?.thread_id ?? null,
    customer_type: profile.customer_type,
    sales_profile: profile.sales_profile,
    recommendation_profile: profile.recommendation_profile,
    confidence: profile.confidence,
    source_sections: sourceSections,
    visits_observed: visits,
    ltv_band: profile.estimated_ltv_band,
    loyalty_member: profile.loyalty_member,
  });

  return profile;
}
