-- ROLLBACK da 20261124002670 (claim do outbox em uma passada, com índices parciais).
--
-- Volta o claim_outbox_events ao corpo da 20261124002660 (cota de mensageria, com
-- contagens e travas por chamada) e remove os cinco índices parciais da 2670.
-- Mesma assinatura e mesmos privilégios (CREATE OR REPLACE). Os eventos já
-- reivindicados não mudam; só o custo e a ordem das próximas reivindicações.
--
-- O histórico de migrações (supabase_migrations.schema_migrations) perde a versão
-- 20261124002670 no fim deste arquivo, se a tabela existir: senão o pré-voo acusaria
-- conformidade falsa e um db push não reaplicaria a migração.
--
-- Ensaio (md5 do corpo voltando ao da 2660): no contêiner temporário, depois da 2670
-- e depois deste rollback; resultado no G0 e na mensagem do commit.

BEGIN;

DROP INDEX IF EXISTS public.idx_outbox_fila_msg_imediato;
DROP INDEX IF EXISTS public.idx_outbox_fila_outros_imediato;
DROP INDEX IF EXISTS public.idx_outbox_fila_msg_retentativa;
DROP INDEX IF EXISTS public.idx_outbox_fila_outros_retentativa;
DROP INDEX IF EXISTS public.idx_outbox_fila_recuperacao_campanha;

CREATE OR REPLACE FUNCTION public.claim_outbox_events(p_batch_size integer DEFAULT 10) RETURNS SETOF public.outbox_events
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_lim integer := greatest(1, least(coalesce(p_batch_size, 10), 100));
  v_cota integer := CASE
    WHEN greatest(1, least(coalesce(p_batch_size, 10), 100)) >= 2
      THEN least(ceil(greatest(1, least(coalesce(p_batch_size, 10), 100)) * 0.7)::integer,
                 greatest(1, least(coalesce(p_batch_size, 10), 100)) - 1)
    ELSE 1
  END;
  v_n_msg integer;
  v_n_out integer;
  v_tira_out integer;
  v_tira_msg integer;
  v_ids uuid[] := '{}';
  v_extra uuid[];
  v_faltam integer;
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

  -- 1) contagens sem trava, limitadas ao lote: acima disso a escolha é a mesma
  SELECT count(*) INTO v_n_msg FROM (
    SELECT 1 FROM public.outbox_events AS outbox
     WHERE ((outbox.status = 'PENDING' AND (outbox.next_attempt_at IS NULL OR outbox.next_attempt_at <= now()))
         OR (outbox.status = 'PROCESSING'
             AND outbox.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
             AND outbox.delivery_started_at IS NULL AND outbox.lease_expires_at IS NOT NULL
             AND outbox.lease_expires_at <= now()))
       AND COALESCE(outbox.channel IN ('whatsapp', 'email', 'sms'), false)
     LIMIT v_lim) AS s;
  SELECT count(*) INTO v_n_out FROM (
    SELECT 1 FROM public.outbox_events AS outbox
     WHERE ((outbox.status = 'PENDING' AND (outbox.next_attempt_at IS NULL OR outbox.next_attempt_at <= now()))
         OR (outbox.status = 'PROCESSING'
             AND outbox.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
             AND outbox.delivery_started_at IS NULL AND outbox.lease_expires_at IS NOT NULL
             AND outbox.lease_expires_at <= now()))
       AND NOT COALESCE(outbox.channel IN ('whatsapp', 'email', 'sms'), false)
     LIMIT v_lim) AS s;

  -- 2) cota: a mensageria até v_cota; os outros levam o resto; a sobra vai para quem tem fila
  v_tira_out := LEAST(v_n_out, v_lim - LEAST(v_n_msg, v_cota));
  v_tira_msg := LEAST(v_n_msg, v_lim - v_tira_out);

  -- 3) trava só o que vai ser reivindicado, grupo a grupo (SKIP LOCKED: quem já foi pego por outro worker sai)
  SELECT coalesce(array_agg(s.id ORDER BY s.created_at, s.id), '{}') INTO v_extra FROM (
    SELECT outbox.id, outbox.created_at FROM public.outbox_events AS outbox
     WHERE ((outbox.status = 'PENDING' AND (outbox.next_attempt_at IS NULL OR outbox.next_attempt_at <= now()))
         OR (outbox.status = 'PROCESSING'
             AND outbox.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
             AND outbox.delivery_started_at IS NULL AND outbox.lease_expires_at IS NOT NULL
             AND outbox.lease_expires_at <= now()))
       AND COALESCE(outbox.channel IN ('whatsapp', 'email', 'sms'), false)
     ORDER BY outbox.created_at, outbox.id
     LIMIT v_tira_msg
     FOR UPDATE OF outbox SKIP LOCKED) AS s;
  v_ids := v_ids || v_extra;
  SELECT coalesce(array_agg(s.id ORDER BY s.created_at, s.id), '{}') INTO v_extra FROM (
    SELECT outbox.id, outbox.created_at FROM public.outbox_events AS outbox
     WHERE ((outbox.status = 'PENDING' AND (outbox.next_attempt_at IS NULL OR outbox.next_attempt_at <= now()))
         OR (outbox.status = 'PROCESSING'
             AND outbox.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
             AND outbox.delivery_started_at IS NULL AND outbox.lease_expires_at IS NOT NULL
             AND outbox.lease_expires_at <= now()))
       AND NOT COALESCE(outbox.channel IN ('whatsapp', 'email', 'sms'), false)
     ORDER BY outbox.created_at, outbox.id
     LIMIT v_tira_out
     FOR UPDATE OF outbox SKIP LOCKED) AS s;
  v_ids := v_ids || v_extra;

  -- 4) reposição: o que outro worker pegou sai do lote; a vaga vai para o próximo elegível,
  --    de qualquer grupo, até o lote (só fica menor quando a fila acabou)
  v_faltam := v_lim - cardinality(v_ids);
  IF v_faltam > 0 THEN
    SELECT coalesce(array_agg(s.id ORDER BY s.created_at, s.id), '{}') INTO v_extra FROM (
      SELECT outbox.id, outbox.created_at FROM public.outbox_events AS outbox
       WHERE ((outbox.status = 'PENDING' AND (outbox.next_attempt_at IS NULL OR outbox.next_attempt_at <= now()))
           OR (outbox.status = 'PROCESSING'
               AND outbox.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
               AND outbox.delivery_started_at IS NULL AND outbox.lease_expires_at IS NOT NULL
               AND outbox.lease_expires_at <= now()))
         AND NOT (outbox.id = ANY (v_ids))
       ORDER BY (CASE WHEN COALESCE(outbox.channel IN ('whatsapp', 'email', 'sms'), false) THEN 0 ELSE 1 END),
                outbox.created_at, outbox.id
       LIMIT v_faltam
       FOR UPDATE OF outbox SKIP LOCKED) AS s;
    v_ids := v_ids || v_extra;
  END IF;

  -- 5) reivindica as travadas
  RETURN QUERY
  UPDATE public.outbox_events AS outbox
     SET status = 'PROCESSING',
         claim_token = gen_random_uuid(),
         claimed_at = transaction_timestamp(),
         lease_expires_at = transaction_timestamp() + interval '2 minutes'
   WHERE outbox.id = ANY (v_ids)
  RETURNING outbox.*;
END;
$$;

-- versão fora do histórico de migrações (se o deploy usa essa tabela)
DO $historico$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002670';
  END IF;
END
$historico$;

COMMIT;
