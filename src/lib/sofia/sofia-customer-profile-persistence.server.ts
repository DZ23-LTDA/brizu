// Sofia Sales Engine — Customer Profile Persistence (PR-022)
//
// Best-effort upsert of derived commercial profiles into
// `public.sofia_customer_profiles`. Safe to call from the Sofia request
// pipeline: never throws, never blocks, never persists PII.
//
// SAFETY CONTRACT (do not weaken without security review):
//  - Only persists derived/observable classifications (PR-021).
//  - Never persists phone, name, email, messages, prompts, tokens, secrets.
//  - Writes use `supabaseAdmin` (service role) and respect RLS by isolating
//    rows per (shop_id, customer_id).

import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import type {
  SofiaCustomerProfile,
  CustomerType,
  SalesProfile,
  RecommendationProfile,
  LtvBand,
} from "@/lib/sofia/sofia-customer-profile.server";

const CUSTOMER_TYPES: ReadonlySet<CustomerType> = new Set([
  "new",
  "returning",
  "loyal",
  "inactive",
  "vip_candidate",
  "vip",
]);
const SALES_PROFILES: ReadonlySet<SalesProfile> = new Set([
  "price_sensitive",
  "premium",
  "convenience",
  "unknown",
]);
const RECOMMENDATION_PROFILES: ReadonlySet<RecommendationProfile> = new Set([
  "haircut_only",
  "beard",
  "combo",
  "premium_services",
  "products",
  "unknown",
]);
const LTV_BANDS: ReadonlySet<LtvBand> = new Set(["low", "mid", "high", "elite", "unknown"]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: string | null | undefined): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

function pickEnum<T extends string>(set: ReadonlySet<T>, value: unknown): T | null {
  return typeof value === "string" && set.has(value as T) ? (value as T) : null;
}

function clampConfidence(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export interface PersistCustomerProfileInput {
  shopId: string;
  customerId: string;
  profile: SofiaCustomerProfile;
  tracer?: SofiaTracer;
  source?: string;
}

export interface PersistCustomerProfileResult {
  persisted: boolean;
  reason?: string;
}

/**
 * Best-effort upsert. NEVER throws; logs the reason via tracer for debugging.
 */
export async function persistSofiaCustomerProfile(
  input: PersistCustomerProfileInput,
): Promise<PersistCustomerProfileResult> {
  const { shopId, customerId, profile, tracer } = input;
  const source = input.source ?? "sofia_sales_engine";

  if (!isUuid(shopId) || !isUuid(customerId)) {
    return { persisted: false, reason: "invalid_scope" };
  }

  const customerType = pickEnum(CUSTOMER_TYPES, profile.customer_type);
  const salesProfile = pickEnum(SALES_PROFILES, profile.sales_profile);
  const recommendationProfile = pickEnum(RECOMMENDATION_PROFILES, profile.recommendation_profile);
  const ltvBand = pickEnum(LTV_BANDS, profile.estimated_ltv_band);

  const row = {
    shop_id: shopId,
    customer_id: customerId,
    customer_type: customerType,
    sales_profile: salesProfile,
    recommendation_profile: recommendationProfile,
    loyalty_member: Boolean(profile.loyalty_member),
    vip_candidate: Boolean(profile.vip_candidate),
    vip: customerType === "vip",
    first_visit: Boolean(profile.first_visit),
    returning_customer: Boolean(profile.returning_customer),
    appointment_frequency:
      typeof profile.appointment_frequency === "number" &&
      Number.isFinite(profile.appointment_frequency)
        ? profile.appointment_frequency
        : null,
    average_days_between_visits:
      typeof profile.average_days_between_visits === "number" &&
      Number.isFinite(profile.average_days_between_visits)
        ? profile.average_days_between_visits
        : null,
    preferred_service_id: isUuid(profile.preferred_service) ? profile.preferred_service : null,
    preferred_professional_id: isUuid(profile.preferred_professional)
      ? profile.preferred_professional
      : null,
    estimated_ltv_band: ltvBand,
    confidence: clampConfidence(profile.confidence),
    source,
    updated_at: new Date().toISOString(),
  };

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("sofia_customer_profiles")
      .upsert(row, { onConflict: "shop_id,customer_id" });

    if (error) {
      tracer?.emit("customer_profile_persisted", {
        shop_id: shopId,
        customer_type: customerType,
        sales_profile: salesProfile,
        recommendation_profile: recommendationProfile,
        confidence: row.confidence,
        source,
        persisted: false,
        error_code: error.code ?? "unknown",
      });
      return { persisted: false, reason: error.code ?? "db_error" };
    }

    tracer?.emit("customer_profile_persisted", {
      shop_id: shopId,
      customer_type: customerType,
      sales_profile: salesProfile,
      recommendation_profile: recommendationProfile,
      confidence: row.confidence,
      source,
      persisted: true,
    });
    return { persisted: true };
  } catch (err) {
    tracer?.emit("customer_profile_persisted", {
      shop_id: shopId,
      customer_type: customerType,
      sales_profile: salesProfile,
      recommendation_profile: recommendationProfile,
      confidence: row.confidence,
      source,
      persisted: false,
      error_code: err instanceof Error ? err.name : "exception",
    });
    return { persisted: false, reason: "exception" };
  }
}
