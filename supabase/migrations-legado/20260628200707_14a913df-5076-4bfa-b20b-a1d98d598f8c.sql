
CREATE TABLE public.sofia_opportunities (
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

CREATE POLICY "Shop owners/staff read own opportunities"
  ON public.sofia_opportunities
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin')
  );

CREATE INDEX sofia_opportunities_shop_created_idx
  ON public.sofia_opportunities (shop_id, created_at DESC);
CREATE INDEX sofia_opportunities_shop_type_created_idx
  ON public.sofia_opportunities (shop_id, opportunity_type, created_at DESC);
CREATE INDEX sofia_opportunities_shop_band_created_idx
  ON public.sofia_opportunities (shop_id, band, created_at DESC);
CREATE INDEX sofia_opportunities_shop_status_created_idx
  ON public.sofia_opportunities (shop_id, status, created_at DESC);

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

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('sofia-opportunities-cleanup-daily')
      WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'sofia-opportunities-cleanup-daily');
    PERFORM cron.schedule(
      'sofia-opportunities-cleanup-daily',
      '20 3 * * *',
      $cron$SELECT public.cleanup_sofia_opportunities(180);$cron$
    );
  END IF;
END
$$;
