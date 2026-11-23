
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('cleanup_sales_hint_events_daily')
      WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup_sales_hint_events_daily');

    PERFORM cron.schedule(
      'cleanup_sales_hint_events_daily',
      '25 3 * * *',
      $cron$SELECT public.cleanup_sales_hint_events(180);$cron$
    );
  END IF;
END$$;
