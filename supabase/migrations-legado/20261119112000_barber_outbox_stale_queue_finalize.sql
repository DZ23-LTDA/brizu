-- Finalize the outbox cutover after the initial consumer migration.
--
-- The first cutover intentionally quarantined WhatsApp events. This follow-up
-- quarantines the remaining historical events in every channel before the
-- consumer is activated, so old notifications are never replayed at cutover.

DO $$
DECLARE
  stale_count integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET'
  ) THEN
    RAISE EXCEPTION 'barber_outbox_finalize: Vault secret CRON_SECRET is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL'
  ) THEN
    RAISE EXCEPTION 'barber_outbox_finalize: Vault secret BARBER_HOOK_BASE_URL is missing';
  END IF;

  INSERT INTO public.dead_letter_events (
    tenant_id, outbox_event_id, event_type, payload, error, attempt_count
  )
  SELECT
    o.tenant_id,
    o.id,
    o.event_type,
    o.payload,
    'stale_before_barber_outbox_consumer_activation',
    o.attempt_count
  FROM public.outbox_events AS o
  WHERE o.status = 'PENDING'
    AND NOT EXISTS (
      SELECT 1
      FROM public.dead_letter_events AS d
      WHERE d.outbox_event_id = o.id
    );

  GET DIAGNOSTICS stale_count = ROW_COUNT;

  UPDATE public.outbox_events AS o
  SET status = 'DEAD_LETTER',
      last_error = 'stale_before_barber_outbox_consumer_activation',
      processed_at = clock_timestamp()
  WHERE o.status = 'PENDING';

  IF EXISTS (
    SELECT 1 FROM cron.job WHERE jobname = 'barber-outbox-process'
  ) THEN
    PERFORM cron.unschedule('barber-outbox-process');
  END IF;

  PERFORM cron.schedule(
    'barber-outbox-process',
    '* * * * *',
    $job$
      SELECT net.http_post(
        url := (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL'
          LIMIT 1
        ) || '/api/cron/outbox-process',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            SELECT decrypted_secret
            FROM vault.decrypted_secrets
            WHERE name = 'CRON_SECRET'
            LIMIT 1
          )
        ),
        body := '{}'::jsonb
      );
    $job$
  );

  RAISE NOTICE 'barber_outbox_finalize: stale events dead-lettered=%', stale_count;
END $$;

-- Rollback (manual, after review):
-- select cron.unschedule('barber-outbox-process');
-- Historical external messages are intentionally not resurrected.
