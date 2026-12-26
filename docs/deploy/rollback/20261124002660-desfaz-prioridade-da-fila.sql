-- ROLLBACK da 20261124002660 (prioridade de mensageria no claim do outbox).
--
-- PROVA de que o corpo da migração inicial é o que está em produção: o histórico
-- do git (git log -S claim_outbox_events -- supabase/migrations) mostra só os
-- commits de base (527699a e e42e366, que consolidaram as migrações antigas numa
-- inicial). Nenhuma migração posterior (a série 2xxx) mudou a função.
--
-- Volta o claim_outbox_events ao corpo da migração inicial: a ordem volta a ser
-- só por criação (created_at, id), sem a cota da mensageria. Mesma assinatura e
-- mesmos privilégios (CREATE OR REPLACE). Os eventos já reivindicados não mudam;
-- só a ordem das próximas reivindicações.
--
-- O histórico de migrações (supabase_migrations.schema_migrations) perde a versão
-- 20261124002660 no fim deste arquivo, se a tabela existir: senão o pré-voo acusaria
-- conformidade falsa e um db push não reaplicaria a migração.
--
-- Para aplicar: rodar no banco de produção, como supabase_admin, num único
-- bloco. O ensaio deste rollback (md5 do corpo voltando ao da migração inicial)
-- está na mensagem do commit que o trouxe.

BEGIN;

CREATE OR REPLACE FUNCTION public.claim_outbox_events(p_batch_size integer DEFAULT 10) RETURNS SETOF public.outbox_events
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  -- The provider ACK and recipient receipt are persisted before the generic
  -- consumer closes its outbox row. If that process crashes in between, this
  -- recovery step observes the durable recipient receipt and closes the outbox
  -- without making it eligible for another provider dispatch.
  UPDATE public.outbox_events AS outbox
     SET status = 'DELIVERED',
         processed_at = COALESCE(outbox.processed_at, transaction_timestamp()),
         last_error = NULL,
         claim_token = NULL,
         claimed_at = NULL,
         lease_expires_at = NULL
    FROM public.whatsapp_campaign_recipients AS recipient
   WHERE outbox.id = recipient.outbox_event_id
     AND outbox.tenant_id = recipient.shop_id
     AND outbox.aggregate_id = recipient.id
     AND outbox.event_type =
       'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
     AND outbox.status = 'PROCESSING'
     AND recipient.status IN ('sent', 'delivered', 'read')
     AND NULLIF(btrim(recipient.external_id), '') IS NOT NULL;

  RETURN QUERY
  WITH candidates AS (
    SELECT outbox.id
      FROM public.outbox_events AS outbox
     WHERE (
       outbox.status = 'PENDING'
       AND (outbox.next_attempt_at IS NULL OR outbox.next_attempt_at <= now())
     ) OR (
       outbox.status = 'PROCESSING'
       AND outbox.event_type =
         'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
       AND outbox.delivery_started_at IS NULL
       AND outbox.lease_expires_at IS NOT NULL
       AND outbox.lease_expires_at <= now()
     )
     ORDER BY outbox.created_at, outbox.id
     FOR UPDATE SKIP LOCKED
     LIMIT greatest(1, least(coalesce(p_batch_size, 10), 100))
  )
  UPDATE public.outbox_events AS outbox
     SET status = 'PROCESSING',
         claim_token = gen_random_uuid(),
         claimed_at = transaction_timestamp(),
         lease_expires_at = transaction_timestamp() + interval '2 minutes'
    FROM candidates
   WHERE outbox.id = candidates.id
  RETURNING outbox.*;
END;
$$;

-- versão fora do histórico de migrações (se o deploy usa essa tabela)
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002660';
  END IF;
END
$historico$;

COMMIT;
