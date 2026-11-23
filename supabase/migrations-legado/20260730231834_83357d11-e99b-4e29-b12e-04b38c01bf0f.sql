DROP POLICY IF EXISTS sofia_audit_own_insert ON public.sofia_audit_log;
CREATE POLICY sofia_audit_own_insert ON public.sofia_audit_log
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.clients_guard_sensitive_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.shop_id IS NOT NULL AND public.is_shop_member(NEW.shop_id, auth.uid()) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.loyalty_points := 0;
    NEW.cashback_balance := 0;
    NEW.reliability_score := COALESCE(NEW.reliability_score, 100);
    NEW.total_no_shows := 0;
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.loyalty_points    := OLD.loyalty_points;
    NEW.cashback_balance  := OLD.cashback_balance;
    NEW.reliability_score := OLD.reliability_score;
    NEW.total_no_shows    := OLD.total_no_shows;
    NEW.shop_id           := OLD.shop_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_clients_guard_sensitive ON public.clients;
CREATE TRIGGER trg_clients_guard_sensitive
BEFORE INSERT OR UPDATE ON public.clients
FOR EACH ROW EXECUTE FUNCTION public.clients_guard_sensitive_columns();

CREATE INDEX IF NOT EXISTS idx_loyalty_tx_shop_created
  ON public.loyalty_transactions (shop_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_wa_conv_shop_unread
  ON public.whatsapp_conversations (shop_id)
  WHERE unread_count > 0 AND status <> 'closed';

CREATE TABLE IF NOT EXISTS public.sofia_quality_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  user_id uuid NULL,
  thread_id text NULL,
  event_name text NOT NULL,
  experiment_group text NULL,
  score numeric NULL,
  quality_band text NULL,
  repeated_questions_detected integer NOT NULL DEFAULT 0,
  repeated_questions_avoided integer NOT NULL DEFAULT 0,
  unnecessary_questions integer NOT NULL DEFAULT 0,
  estimated_turns_saved integer NOT NULL DEFAULT 0,
  guidance_used boolean NOT NULL DEFAULT false,
  hints_consumed integer NOT NULL DEFAULT 0,
  conversation_steps integer NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sofia_quality_events_shop_created
  ON public.sofia_quality_events (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sofia_quality_events_event_created
  ON public.sofia_quality_events (event_name, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sofia_quality_events_group_created
  ON public.sofia_quality_events (experiment_group, created_at DESC);

GRANT SELECT ON public.sofia_quality_events TO authenticated;
GRANT ALL ON public.sofia_quality_events TO service_role;

ALTER TABLE public.sofia_quality_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shop staff read own quality events" ON public.sofia_quality_events;
CREATE POLICY "Shop staff read own quality events"
  ON public.sofia_quality_events
  FOR SELECT
  TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()));

DROP POLICY IF EXISTS "Super admins read all quality events" ON public.sofia_quality_events;
CREATE POLICY "Super admins read all quality events"
  ON public.sofia_quality_events
  FOR SELECT
  TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role));

ALTER TABLE public.sofia_quality_events
  ADD COLUMN IF NOT EXISTS intent text,
  ADD COLUMN IF NOT EXISTS journey_stage text,
  ADD COLUMN IF NOT EXISTS persona text,
  ADD COLUMN IF NOT EXISTS source text DEFAULT 'sofia_chat';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sofia_quality_events_intent_check'
  ) THEN
    ALTER TABLE public.sofia_quality_events
      ADD CONSTRAINT sofia_quality_events_intent_check
      CHECK (intent IS NULL OR intent IN (
        'book_appointment','reschedule_appointment','cancel_appointment',
        'check_availability','ask_price','ask_services','ask_professional',
        'ask_location','ask_hours','ask_promotion','loyalty','payment',
        'human_handoff','complaint','review','unknown'
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sofia_quality_events_journey_stage_check'
  ) THEN
    ALTER TABLE public.sofia_quality_events
      ADD CONSTRAINT sofia_quality_events_journey_stage_check
      CHECK (journey_stage IS NULL OR journey_stage IN (
        'new_contact','identified_client','selecting_service','selecting_professional',
        'selecting_time','confirming_booking','booking_created','post_booking',
        'support','handoff'
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sofia_quality_events_source_check'
  ) THEN
    ALTER TABLE public.sofia_quality_events
      ADD CONSTRAINT sofia_quality_events_source_check
      CHECK (source IS NULL OR source IN ('sofia_chat','sofia_whatsapp','sofia_test'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sqe_shop_intent_created
  ON public.sofia_quality_events (shop_id, intent, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sqe_shop_journey_created
  ON public.sofia_quality_events (shop_id, journey_stage, created_at DESC);

CREATE OR REPLACE FUNCTION public.cleanup_sofia_quality_events(retention_days integer DEFAULT 90)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 90));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sofia_quality_events
   WHERE created_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_sofia_quality_events(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cleanup_sofia_quality_events(integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_quality_events(integer) TO service_role;

CREATE TABLE IF NOT EXISTS public.sofia_customer_profiles (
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

DROP POLICY IF EXISTS "Shop staff reads own profiles" ON public.sofia_customer_profiles;
CREATE POLICY "Shop staff reads own profiles"
  ON public.sofia_customer_profiles
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_member(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE INDEX IF NOT EXISTS sofia_customer_profiles_shop_type_idx
  ON public.sofia_customer_profiles (shop_id, customer_type);
CREATE INDEX IF NOT EXISTS sofia_customer_profiles_shop_sales_idx
  ON public.sofia_customer_profiles (shop_id, sales_profile);
CREATE INDEX IF NOT EXISTS sofia_customer_profiles_shop_reco_idx
  ON public.sofia_customer_profiles (shop_id, recommendation_profile);
CREATE INDEX IF NOT EXISTS sofia_customer_profiles_shop_updated_idx
  ON public.sofia_customer_profiles (shop_id, updated_at DESC);

DROP TRIGGER IF EXISTS sofia_customer_profiles_set_updated_at ON public.sofia_customer_profiles;
CREATE TRIGGER sofia_customer_profiles_set_updated_at
  BEFORE UPDATE ON public.sofia_customer_profiles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();