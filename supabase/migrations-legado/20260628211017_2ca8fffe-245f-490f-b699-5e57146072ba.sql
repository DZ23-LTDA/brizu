-- PR-034: Sofia Relationship Engine — Return Prediction Persistence

-- 1) Table
CREATE TABLE IF NOT EXISTS public.sofia_return_predictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  predicted_return_date date NOT NULL,
  return_window_start date NULL,
  return_window_end date NULL,
  prediction_confidence numeric NOT NULL,
  recurrence_pattern text NULL,
  urgency text NULL,
  overdue boolean NULL,
  recommendation text NULL,
  source text NOT NULL DEFAULT 'relationship_engine',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT srp_conf_chk CHECK (prediction_confidence >= 0 AND prediction_confidence <= 100),
  CONSTRAINT srp_urgency_chk CHECK (urgency IS NULL OR urgency IN ('none','low','medium','high','critical')),
  CONSTRAINT srp_recurrence_chk CHECK (recurrence_pattern IS NULL OR recurrence_pattern IN ('frequent','regular','occasional','sporadic','unknown')),
  CONSTRAINT srp_recommendation_chk CHECK (recommendation IS NULL OR recommendation IN ('no_action','monitor','gentle_nudge','reengage','recover','critical_recovery')),
  CONSTRAINT srp_source_len CHECK (length(source) <= 64),
  CONSTRAINT srp_window_chk CHECK (
    return_window_start IS NULL OR return_window_end IS NULL OR return_window_start <= return_window_end
  )
);

-- 2) Grants
GRANT SELECT ON public.sofia_return_predictions TO authenticated;
GRANT ALL ON public.sofia_return_predictions TO service_role;

-- 3) RLS
ALTER TABLE public.sofia_return_predictions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Shop owners/staff read own return predictions"
  ON public.sofia_return_predictions
  FOR SELECT
  TO authenticated
  USING (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

-- INSERT/UPDATE/DELETE: no policy -> blocked for authenticated; service_role bypasses RLS.

-- 4) Indexes
CREATE INDEX IF NOT EXISTS srp_shop_created_idx
  ON public.sofia_return_predictions (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS srp_shop_customer_created_idx
  ON public.sofia_return_predictions (shop_id, customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS srp_shop_urgency_idx
  ON public.sofia_return_predictions (shop_id, urgency);
CREATE INDEX IF NOT EXISTS srp_predicted_date_idx
  ON public.sofia_return_predictions (predicted_return_date);

-- 5) Retention
CREATE OR REPLACE FUNCTION public.cleanup_sofia_return_predictions(retention_days integer DEFAULT 365)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_days integer := GREATEST(1, COALESCE(retention_days, 365));
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.sofia_return_predictions
   WHERE created_at < (now() - make_interval(days => v_days));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.cleanup_sofia_return_predictions(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_return_predictions(integer) TO service_role;

-- 6) Cron (daily 04:35 UTC)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('cleanup_sofia_return_predictions_daily')
      WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup_sofia_return_predictions_daily');

    PERFORM cron.schedule(
      'cleanup_sofia_return_predictions_daily',
      '35 4 * * *',
      $cron$SELECT public.cleanup_sofia_return_predictions(365);$cron$
    );
  END IF;
END$$;