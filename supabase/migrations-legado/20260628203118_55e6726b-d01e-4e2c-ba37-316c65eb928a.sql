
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
  -- Mark IGNORED: opportunities with an applied hint older than the window,
  -- still in `detected`, and never converted.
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

  -- Mark EXPIRED: detected opportunities older than the expire window.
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

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('mark_stale_opportunities_daily')
      WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mark_stale_opportunities_daily');

    PERFORM cron.schedule(
      'mark_stale_opportunities_daily',
      '5 4 * * *',
      $cron$SELECT public.mark_stale_opportunities(180, 14);$cron$
    );
  END IF;
END$$;
