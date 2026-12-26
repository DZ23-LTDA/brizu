-- =============================================================================
-- BRIZU — CONSUMIDOR DA FILA DE SAÍDA (outbox) A CADA MINUTO
--
-- Recria a única tarefa agendada do Barber que o Brizu precisa (a de produção em
-- 2026-11-23 era `barber-outbox-process`; a outra, `dz23_backup_guard`, é do
-- núcleo DZ23 e não entra). Mesmo comportamento das migrações legadas
-- 20261119110000_barber_outbox_consumer_cutover e
-- 20261119112000_barber_outbox_stale_queue_finalize:
--
--   1. FALHA DE PROPÓSITO se o cofre (Vault) não tiver CRON_SECRET e
--      BARBER_HOOK_BASE_URL. Na implantação, grave os dois segredos ANTES de
--      aplicar as migrações. O endereço e a senha nunca ficam no código.
--   2. Coloca em quarentena (dead letter) todo evento PENDENTE de qualquer canal,
--      para nunca reenviar mensagens antigas quando o consumidor liga — inclusive
--      quando os dados da produção forem importados no dia da virada.
--   3. Agenda a chamada protegida a cada minuto.
--
-- Desfazer (manual, depois de revisar): select cron.unschedule('barber-outbox-process');
-- Mensagens antigas não são ressuscitadas de propósito.
-- =============================================================================

DO $$
DECLARE
  stale_count integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET'
  ) THEN
    RAISE EXCEPTION 'brizu_consumidor_da_fila: Vault secret CRON_SECRET is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL'
  ) THEN
    RAISE EXCEPTION 'brizu_consumidor_da_fila: Vault secret BARBER_HOOK_BASE_URL is missing';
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

  RAISE NOTICE 'brizu_consumidor_da_fila: eventos antigos em quarentena=%', stale_count;
END $$;
