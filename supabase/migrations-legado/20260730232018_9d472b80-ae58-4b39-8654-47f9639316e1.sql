CREATE OR REPLACE FUNCTION public.cleanup_sofia_customer_profiles()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  removed integer;
BEGIN
  DELETE FROM public.sofia_customer_profiles
   WHERE updated_at < (now() - interval '365 days');
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_sofia_customer_profiles() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_customer_profiles() TO service_role;

CREATE TABLE IF NOT EXISTS public.sofia_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  customer_id uuid NULL,
  thread_id text NULL,
  opportunity_type text NOT NULL,
  confidence numeric NOT NULL DEFAULT 0,
  priority text NULL,
  score numeric NOT NULL DEFAULT 0,
  band text NOT NULL,
  detected_from text[] NOT NULL DEFAULT '{}',
  reason_code text NULL,
  source text NOT NULL DEFAULT 'sofia_sales_engine',
  status text NOT NULL DEFAULT 'detected',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sofia_opportunities_type_chk CHECK (opportunity_type IN (
    'beard_combo','premium_upgrade','haircut_frequency','loyalty_invitation',
    'membership_candidate','product_offer','inactive_return','vip_upgrade',
    'birthday','unknown'
  )),
  CONSTRAINT sofia_opportunities_band_chk CHECK (band IN ('ignore','low','medium','high','very_high')),
  CONSTRAINT sofia_opportunities_status_chk CHECK (status IN ('detected','ignored','converted','expired')),
  CONSTRAINT sofia_opportunities_priority_chk CHECK (priority IS NULL OR priority IN ('low','medium','high','critical')),
  CONSTRAINT sofia_opportunities_confidence_chk CHECK (confidence >= 0 AND confidence <= 1),
  CONSTRAINT sofia_opportunities_score_chk CHECK (score >= 0 AND score <= 100)
);

GRANT SELECT ON public.sofia_opportunities TO authenticated;
GRANT ALL ON public.sofia_opportunities TO service_role;

ALTER TABLE public.sofia_opportunities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shop owners/staff read own opportunities" ON public.sofia_opportunities;
CREATE POLICY "Shop owners/staff read own opportunities"
  ON public.sofia_opportunities
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin')
  );

CREATE INDEX IF NOT EXISTS sofia_opportunities_shop_created_idx
  ON public.sofia_opportunities (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sofia_opportunities_shop_type_created_idx
  ON public.sofia_opportunities (shop_id, opportunity_type, created_at DESC);
CREATE INDEX IF NOT EXISTS sofia_opportunities_shop_band_created_idx
  ON public.sofia_opportunities (shop_id, band, created_at DESC);
CREATE INDEX IF NOT EXISTS sofia_opportunities_shop_status_created_idx
  ON public.sofia_opportunities (shop_id, status, created_at DESC);

DROP TRIGGER IF EXISTS sofia_opportunities_set_updated_at ON public.sofia_opportunities;
CREATE TRIGGER sofia_opportunities_set_updated_at
  BEFORE UPDATE ON public.sofia_opportunities
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.cleanup_sofia_opportunities(retention_days integer DEFAULT 180)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 180));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sofia_opportunities
   WHERE status <> 'converted'
     AND created_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_sofia_opportunities(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_opportunities(integer) TO service_role;

CREATE TABLE IF NOT EXISTS public.sales_hint_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  customer_id uuid NULL,
  opportunity_id uuid NULL REFERENCES public.sofia_opportunities(id) ON DELETE SET NULL,
  thread_id text NULL,
  event_name text NOT NULL,
  opportunity_type text NOT NULL,
  score numeric NOT NULL DEFAULT 0,
  confidence numeric NOT NULL DEFAULT 0,
  suggested_moment text NOT NULL,
  should_offer_now boolean NOT NULL DEFAULT false,
  applied boolean NOT NULL DEFAULT false,
  skipped_reason text NULL,
  source text NOT NULL DEFAULT 'sofia_sales_engine',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_hint_events_event_chk CHECK (event_name IN ('sales_hint_generated','sales_hint_applied','sales_hint_skipped')),
  CONSTRAINT sales_hint_events_type_chk CHECK (opportunity_type IN ('beard_combo','premium_upgrade','haircut_frequency','loyalty_invitation','membership_candidate','product_offer','inactive_return','vip_upgrade','birthday','unknown')),
  CONSTRAINT sales_hint_events_moment_chk CHECK (suggested_moment IN ('now','after_booking','post_service','later','never')),
  CONSTRAINT sales_hint_events_score_chk CHECK (score >= 0 AND score <= 100),
  CONSTRAINT sales_hint_events_conf_chk CHECK (confidence >= 0 AND confidence <= 1),
  CONSTRAINT sales_hint_events_thread_len CHECK (thread_id IS NULL OR length(thread_id) <= 128),
  CONSTRAINT sales_hint_events_reason_len CHECK (skipped_reason IS NULL OR length(skipped_reason) <= 64),
  CONSTRAINT sales_hint_events_source_len CHECK (length(source) <= 64)
);

GRANT SELECT ON public.sales_hint_events TO authenticated;
GRANT ALL ON public.sales_hint_events TO service_role;

ALTER TABLE public.sales_hint_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shop owners/staff read own sales hint events" ON public.sales_hint_events;
CREATE POLICY "Shop owners/staff read own sales hint events"
  ON public.sales_hint_events
  FOR SELECT
  TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role));

CREATE INDEX IF NOT EXISTS sales_hint_events_shop_created_idx
  ON public.sales_hint_events (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sales_hint_events_shop_type_created_idx
  ON public.sales_hint_events (shop_id, opportunity_type, created_at DESC);
CREATE INDEX IF NOT EXISTS sales_hint_events_shop_event_created_idx
  ON public.sales_hint_events (shop_id, event_name, created_at DESC);
CREATE INDEX IF NOT EXISTS sales_hint_events_opportunity_idx
  ON public.sales_hint_events (opportunity_id);

CREATE OR REPLACE FUNCTION public.cleanup_sales_hint_events(retention_days integer DEFAULT 180)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 180));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sales_hint_events
   WHERE created_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_opportunity_status(
  _opportunity_id uuid,
  _status text,
  _reason text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_updated integer := 0;
BEGIN
  IF _opportunity_id IS NULL THEN RETURN false; END IF;
  IF _status NOT IN ('converted','ignored','expired') THEN
    RAISE EXCEPTION 'invalid_status';
  END IF;

  UPDATE public.sofia_opportunities
     SET status = _status,
         updated_at = now()
   WHERE id = _opportunity_id
     AND status = 'detected';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$function$;

REVOKE ALL ON FUNCTION public.mark_opportunity_status(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mark_opportunity_status(uuid, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.mark_opportunity_status(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_sales_hint_events(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_sales_hint_events(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.mark_stale_opportunities(
  stale_minutes int DEFAULT 180,
  expire_days   int DEFAULT 14
)
RETURNS TABLE(ignored_count int, expired_count int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ignored int := 0;
  v_expired int := 0;
BEGIN
  WITH stale AS (
    SELECT DISTINCT e.opportunity_id AS id
    FROM public.sales_hint_events e
    WHERE e.event_name = 'sales_hint_applied'
      AND e.opportunity_id IS NOT NULL
      AND e.created_at < now() - make_interval(mins => stale_minutes)
  )
  UPDATE public.sofia_opportunities o
  SET status = 'ignored', updated_at = now()
  WHERE o.status = 'detected'
    AND o.id IN (SELECT id FROM stale);
  GET DIAGNOSTICS v_ignored = ROW_COUNT;

  UPDATE public.sofia_opportunities o
  SET status = 'expired', updated_at = now()
  WHERE o.status = 'detected'
    AND o.created_at < now() - make_interval(days => expire_days);
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  RETURN QUERY SELECT v_ignored, v_expired;
END
$$;

REVOKE EXECUTE ON FUNCTION public.mark_stale_opportunities(int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_stale_opportunities(int, int) TO service_role;

CREATE TABLE IF NOT EXISTS public.sofia_relationship_health (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  relationship_score numeric NOT NULL,
  relationship_band text NOT NULL,
  loyalty_strength text NULL,
  engagement_level text NULL,
  recurrence_level text NULL,
  inactivity_risk text NULL,
  churn_risk text NULL,
  recovery_priority text NULL,
  recommendation text NULL,
  confidence numeric NULL,
  source text NOT NULL DEFAULT 'sofia_relationship_engine',
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT srh_score_chk CHECK (relationship_score >= 0 AND relationship_score <= 100),
  CONSTRAINT srh_conf_chk CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 100)),
  CONSTRAINT srh_band_chk CHECK (relationship_band IN ('excellent','good','regular','attention','critical')),
  CONSTRAINT srh_loyalty_chk CHECK (loyalty_strength IS NULL OR loyalty_strength IN ('none','weak','moderate','strong')),
  CONSTRAINT srh_engagement_chk CHECK (engagement_level IS NULL OR engagement_level IN ('low','medium','high')),
  CONSTRAINT srh_recurrence_chk CHECK (recurrence_level IS NULL OR recurrence_level IN ('sporadic','occasional','regular','frequent')),
  CONSTRAINT srh_inact_chk CHECK (inactivity_risk IS NULL OR inactivity_risk IN ('low','medium','high','critical')),
  CONSTRAINT srh_churn_chk CHECK (churn_risk IS NULL OR churn_risk IN ('low','medium','high','critical')),
  CONSTRAINT srh_recovery_chk CHECK (recovery_priority IS NULL OR recovery_priority IN ('low','medium','high','critical')),
  CONSTRAINT srh_recommendation_chk CHECK (recommendation IS NULL OR recommendation IN ('maintain','nurture','reactivate','recover','monitor')),
  CONSTRAINT srh_source_len CHECK (length(source) <= 64),
  CONSTRAINT srh_shop_customer_unique UNIQUE (shop_id, customer_id)
);

GRANT SELECT ON public.sofia_relationship_health TO authenticated;
GRANT ALL ON public.sofia_relationship_health TO service_role;

ALTER TABLE public.sofia_relationship_health ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shop owners/staff read own relationship health" ON public.sofia_relationship_health;
CREATE POLICY "Shop owners/staff read own relationship health"
  ON public.sofia_relationship_health
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE INDEX IF NOT EXISTS srh_shop_updated_idx
  ON public.sofia_relationship_health (shop_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS srh_shop_band_idx
  ON public.sofia_relationship_health (shop_id, relationship_band);
CREATE INDEX IF NOT EXISTS srh_shop_churn_idx
  ON public.sofia_relationship_health (shop_id, churn_risk);

CREATE OR REPLACE FUNCTION public.cleanup_sofia_relationship_health(retention_days integer DEFAULT 365)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 365));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sofia_relationship_health
   WHERE updated_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.cleanup_sofia_relationship_health(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_relationship_health(integer) TO service_role;

CREATE TABLE IF NOT EXISTS public.sofia_relationship_hint_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  customer_id uuid NULL,
  thread_id text NULL,
  event_name text NOT NULL,
  hint_type text NOT NULL,
  priority text NOT NULL,
  score numeric NOT NULL DEFAULT 0,
  confidence numeric NOT NULL DEFAULT 0,
  suggested_moment text NOT NULL,
  should_act_now boolean NOT NULL DEFAULT false,
  reason_code text NULL,
  source text NOT NULL DEFAULT 'sofia_relationship_engine',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT srhe_event_chk CHECK (event_name IN (
    'relationship_hint_generated','relationship_hint_skipped'
  )),
  CONSTRAINT srhe_hint_type_chk CHECK (hint_type IN (
    'reengage_client','thank_loyal_client','invite_loyalty','ask_feedback',
    'suggest_return_visit','birthday_care','vip_attention','human_follow_up','unknown'
  )),
  CONSTRAINT srhe_priority_chk CHECK (priority IN ('low','medium','high','critical')),
  CONSTRAINT srhe_moment_chk CHECK (suggested_moment IN (
    'now','after_booking','post_service','later','never'
  )),
  CONSTRAINT srhe_score_chk CHECK (score >= 0 AND score <= 100),
  CONSTRAINT srhe_conf_chk CHECK (confidence >= 0 AND confidence <= 1),
  CONSTRAINT srhe_thread_len CHECK (thread_id IS NULL OR length(thread_id) <= 128),
  CONSTRAINT srhe_reason_len CHECK (reason_code IS NULL OR length(reason_code) <= 64),
  CONSTRAINT srhe_source_len CHECK (length(source) <= 64)
);

GRANT SELECT ON public.sofia_relationship_hint_events TO authenticated;
GRANT ALL ON public.sofia_relationship_hint_events TO service_role;

ALTER TABLE public.sofia_relationship_hint_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shop owners/staff read own relationship hint events" ON public.sofia_relationship_hint_events;
CREATE POLICY "Shop owners/staff read own relationship hint events"
  ON public.sofia_relationship_hint_events
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

CREATE INDEX IF NOT EXISTS srhe_shop_created_idx
  ON public.sofia_relationship_hint_events (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS srhe_shop_type_created_idx
  ON public.sofia_relationship_hint_events (shop_id, hint_type, created_at DESC);
CREATE INDEX IF NOT EXISTS srhe_shop_event_created_idx
  ON public.sofia_relationship_hint_events (shop_id, event_name, created_at DESC);
CREATE INDEX IF NOT EXISTS srhe_shop_priority_created_idx
  ON public.sofia_relationship_hint_events (shop_id, priority, created_at DESC);

CREATE OR REPLACE FUNCTION public.cleanup_sofia_relationship_hint_events(
  retention_days integer DEFAULT 180
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 180));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sofia_relationship_hint_events
   WHERE created_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_sofia_relationship_hint_events(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_relationship_hint_events(integer) TO service_role;