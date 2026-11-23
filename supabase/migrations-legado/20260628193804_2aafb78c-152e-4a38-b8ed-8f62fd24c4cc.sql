
CREATE TABLE public.sofia_customer_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  customer_type text,
  sales_profile text,
  recommendation_profile text,
  loyalty_member boolean NOT NULL DEFAULT false,
  vip_candidate boolean NOT NULL DEFAULT false,
  vip boolean NOT NULL DEFAULT false,
  first_visit boolean NOT NULL DEFAULT false,
  returning_customer boolean NOT NULL DEFAULT false,
  appointment_frequency numeric,
  average_days_between_visits numeric,
  preferred_service_id uuid,
  preferred_professional_id uuid,
  estimated_ltv_band text,
  confidence numeric NOT NULL DEFAULT 0,
  source text NOT NULL DEFAULT 'sofia_sales_engine',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sofia_customer_profiles_shop_customer_unique UNIQUE (shop_id, customer_id),
  CONSTRAINT sofia_customer_profiles_customer_type_chk CHECK (
    customer_type IS NULL OR customer_type IN ('new','returning','loyal','inactive','vip_candidate','vip')
  ),
  CONSTRAINT sofia_customer_profiles_sales_profile_chk CHECK (
    sales_profile IS NULL OR sales_profile IN ('price_sensitive','premium','convenience','unknown')
  ),
  CONSTRAINT sofia_customer_profiles_recommendation_profile_chk CHECK (
    recommendation_profile IS NULL OR recommendation_profile IN ('haircut_only','beard','combo','premium_services','products','unknown')
  ),
  CONSTRAINT sofia_customer_profiles_ltv_band_chk CHECK (
    estimated_ltv_band IS NULL OR estimated_ltv_band IN ('low','mid','high','elite','unknown')
  ),
  CONSTRAINT sofia_customer_profiles_confidence_chk CHECK (confidence >= 0 AND confidence <= 1)
);

GRANT SELECT ON public.sofia_customer_profiles TO authenticated;
GRANT ALL ON public.sofia_customer_profiles TO service_role;

ALTER TABLE public.sofia_customer_profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Shop staff reads own profiles"
  ON public.sofia_customer_profiles
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_member(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE INDEX sofia_customer_profiles_shop_type_idx
  ON public.sofia_customer_profiles (shop_id, customer_type);
CREATE INDEX sofia_customer_profiles_shop_sales_idx
  ON public.sofia_customer_profiles (shop_id, sales_profile);
CREATE INDEX sofia_customer_profiles_shop_reco_idx
  ON public.sofia_customer_profiles (shop_id, recommendation_profile);
CREATE INDEX sofia_customer_profiles_shop_updated_idx
  ON public.sofia_customer_profiles (shop_id, updated_at DESC);

CREATE TRIGGER sofia_customer_profiles_set_updated_at
  BEFORE UPDATE ON public.sofia_customer_profiles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
