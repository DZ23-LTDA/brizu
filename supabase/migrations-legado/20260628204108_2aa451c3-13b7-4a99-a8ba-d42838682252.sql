-- PR-030: Sofia Relationship Engine — Persistence & Analytics

-- 1) Table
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

-- 2) Grants
GRANT SELECT ON public.sofia_relationship_health TO authenticated;
GRANT ALL ON public.sofia_relationship_health TO service_role;

-- 3) RLS
ALTER TABLE public.sofia_relationship_health ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Shop owners/staff read own relationship health"
  ON public.sofia_relationship_health
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

-- INSERT/UPDATE/DELETE: no policy → blocked for authenticated; service_role bypasses RLS.

-- 4) Indexes
CREATE INDEX IF NOT EXISTS srh_shop_updated_idx
  ON public.sofia_relationship_health (shop_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS srh_shop_band_idx
  ON public.sofia_relationship_health (shop_id, relationship_band);
CREATE INDEX IF NOT EXISTS srh_shop_churn_idx
  ON public.sofia_relationship_health (shop_id, churn_risk);

-- 5) Retention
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

-- 6) Cron (daily 04:25 UTC)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('cleanup_sofia_relationship_health_daily')
      WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup_sofia_relationship_health_daily');

    PERFORM cron.schedule(
      'cleanup_sofia_relationship_health_daily',
      '25 4 * * *',
      $cron$SELECT public.cleanup_sofia_relationship_health(365);$cron$
    );
  END IF;
END$$;