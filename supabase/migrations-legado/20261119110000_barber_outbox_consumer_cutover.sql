-- Barber outbox cutover
--
-- The consumer endpoint is protected by CRON_SECRET and must be invoked by
-- pg_cron. This migration deliberately fails closed when the two required
-- Vault entries are absent. The application secret is provisioned outside Git.
--
-- Existing WhatsApp events are not replayed during cutover. They are retained
-- in dead_letter_events with an explicit reason so stale appointment notices
-- and replies cannot be sent unexpectedly after the consumer is enabled.

DO $$
DECLARE
  stale_count integer;
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RAISE EXCEPTION 'barber_outbox_cutover: pg_cron is unavailable';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET'
  ) THEN
    RAISE EXCEPTION 'barber_outbox_cutover: Vault secret CRON_SECRET is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL'
  ) THEN
    RAISE EXCEPTION 'barber_outbox_cutover: Vault secret BARBER_HOOK_BASE_URL is missing';
  END IF;

  INSERT INTO public.dead_letter_events (
    tenant_id, outbox_event_id, event_type, payload, error, attempt_count
  )
  SELECT
    o.tenant_id,
    o.id,
    o.event_type,
    o.payload,
    'stale_before_barber_outbox_cutover',
    o.attempt_count
  FROM public.outbox_events AS o
  WHERE o.channel = 'whatsapp'
    AND o.status = 'PENDING'
    AND NOT EXISTS (
      SELECT 1
      FROM public.dead_letter_events AS d
      WHERE d.outbox_event_id = o.id
    );

  GET DIAGNOSTICS stale_count = ROW_COUNT;

  UPDATE public.outbox_events AS o
  SET status = 'DEAD_LETTER',
      last_error = 'stale_before_barber_outbox_cutover',
      processed_at = clock_timestamp()
  WHERE o.channel = 'whatsapp'
    AND o.status = 'PENDING';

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

  RAISE NOTICE 'barber_outbox_cutover: stale WhatsApp events dead-lettered=%', stale_count;
END $$;

-- Rollback (manual, after review):
-- select cron.unschedule('barber-outbox-process');
-- This migration intentionally does not resurrect stale external messages.
