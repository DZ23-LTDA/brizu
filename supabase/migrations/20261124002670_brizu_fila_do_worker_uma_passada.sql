-- Migração 20261124002670: claim do outbox em uma passada, com índices parciais.
--
-- Motivo: a 20261124002660 (cota de mensageria) fazia quatro varreduras do conjunto
-- elegível por chamada (duas contagens e duas travas), e cada uma ordenava a fila
-- inteira. Medido com 200 mil eventos (contêiner temporário): o claim da 2660 ficou
-- cerca de 65% mais lento que o da base.
--
-- O que muda (a regra de cota é a mesma da 2660):
--   1. os candidatos são lidos SEM trava, em ramos com índice ordenado e LIMIT: o
--      ramo imediato (sem próxima tentativa), o ramo de retentativa (próxima tentativa
--      já vencida) e o de recuperação de campanha (PROCESSING com lease vencido);
--   2. a cota é aplicada sobre os candidatos (no máximo o lote por grupo);
--   3. só as linhas que vão ser reivindicadas são travadas (FOR UPDATE SKIP LOCKED,
--      com LIMIT igual à cota e elegibilidade repetida: o Postgres reavalia a linha
--      depois de uma concorrência). Nada travado fica sem ser reivindicado;
--   4. se a concorrência deixou vagas, a reposição pega o próximo elegível, de
--      qualquer grupo (como na 2660);
--   5. cinco índices parciais em (created_at, id) ou (próxima tentativa / lease, created_at, id).
--
-- Regra da cota (inalterada): o lote tem `lim` vagas; a mensageria (whatsapp, email,
-- sms) leva até 70% (arredondado para cima, no máximo lim-1); os outros canais levam o
-- resto; a vaga que um grupo não usa vai para o outro. Lote de 1: a única vaga é da
-- mensageria (exceção por desenho). Eventos com next_attempt_at no futuro continuam
-- fora do lote (a condição é a mesma de antes).
--
-- Mesma assinatura, mesma SECURITY DEFINER e search_path: CREATE OR REPLACE mantém
-- os privilégios (o espelho do corte, scripts/cutover/reconciliar-acl-funcoes.sql,
-- não muda; conferir com scripts/cutover/conferir-acl-gerado.sh).
--
-- Índices: CREATE INDEX sem CONCURRENTLY segura escrita em outbox_events durante a
-- construção. Em produção, a janela deve ser planejada (ver o G0 e o PLANO).
--
-- Rollback: docs/deploy/rollback/20261124002670-volta-para-2660.sql (volta ao corpo
-- da 2660 e remove os cinco índices).
-- Pré-voo: docs/deploy/pre-voo-migracoes.sql, lista do passo 0.

CREATE INDEX IF NOT EXISTS idx_outbox_fila_msg_imediato
  ON public.outbox_events (created_at, id)
  WHERE status = 'PENDING' AND next_attempt_at IS NULL
    AND COALESCE(channel IN ('whatsapp', 'email', 'sms'), false);

CREATE INDEX IF NOT EXISTS idx_outbox_fila_outros_imediato
  ON public.outbox_events (created_at, id)
  WHERE status = 'PENDING' AND next_attempt_at IS NULL
    AND NOT COALESCE(channel IN ('whatsapp', 'email', 'sms'), false);

CREATE INDEX IF NOT EXISTS idx_outbox_fila_msg_retentativa
  ON public.outbox_events (next_attempt_at, created_at, id)
  WHERE status = 'PENDING' AND next_attempt_at IS NOT NULL
    AND COALESCE(channel IN ('whatsapp', 'email', 'sms'), false);

CREATE INDEX IF NOT EXISTS idx_outbox_fila_outros_retentativa
  ON public.outbox_events (next_attempt_at, created_at, id)
  WHERE status = 'PENDING' AND next_attempt_at IS NOT NULL
    AND NOT COALESCE(channel IN ('whatsapp', 'email', 'sms'), false);

CREATE INDEX IF NOT EXISTS idx_outbox_fila_recuperacao_campanha
  ON public.outbox_events (lease_expires_at, created_at, id)
  WHERE status = 'PROCESSING'
    AND event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
    AND delivery_started_at IS NULL
    AND lease_expires_at IS NOT NULL;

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
  v_cand_msg uuid[];
  v_cand_out uuid[];
  v_tira_out integer;
  v_tira_msg integer;
  v_pega_msg uuid[];
  v_pega_out uuid[];
  v_pega_extra uuid[];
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

  -- 1) candidatos sem trava: até v_lim de cada grupo, na ordem de criação, vindos dos
  --    três ramos (cada um com índice ordenado e LIMIT)
  SELECT coalesce(array_agg(s.id ORDER BY s.created_at, s.id), '{}') INTO v_cand_msg
    FROM (SELECT u.id, u.created_at FROM (
            (SELECT o.id, o.created_at FROM public.outbox_events AS o
              WHERE o.status = 'PENDING' AND o.next_attempt_at IS NULL
                AND COALESCE(o.channel IN ('whatsapp', 'email', 'sms'), false)
              ORDER BY o.created_at, o.id LIMIT v_lim)
            UNION ALL
            (SELECT o.id, o.created_at FROM public.outbox_events AS o
              WHERE o.status = 'PENDING' AND o.next_attempt_at IS NOT NULL
                AND o.next_attempt_at <= now()
                AND COALESCE(o.channel IN ('whatsapp', 'email', 'sms'), false)
              ORDER BY o.created_at, o.id LIMIT v_lim)
            UNION ALL
            (SELECT o.id, o.created_at FROM public.outbox_events AS o
              WHERE o.status = 'PROCESSING'
                AND o.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
                AND o.delivery_started_at IS NULL
                AND o.lease_expires_at IS NOT NULL AND o.lease_expires_at <= now()
                AND COALESCE(o.channel IN ('whatsapp', 'email', 'sms'), false)
              ORDER BY o.created_at, o.id LIMIT v_lim)) u
           ORDER BY u.created_at, u.id
           LIMIT v_lim) s;

  SELECT coalesce(array_agg(s.id ORDER BY s.created_at, s.id), '{}') INTO v_cand_out
    FROM (SELECT u.id, u.created_at FROM (
            (SELECT o.id, o.created_at FROM public.outbox_events AS o
              WHERE o.status = 'PENDING' AND o.next_attempt_at IS NULL
                AND NOT COALESCE(o.channel IN ('whatsapp', 'email', 'sms'), false)
              ORDER BY o.created_at, o.id LIMIT v_lim)
            UNION ALL
            (SELECT o.id, o.created_at FROM public.outbox_events AS o
              WHERE o.status = 'PENDING' AND o.next_attempt_at IS NOT NULL
                AND o.next_attempt_at <= now()
                AND NOT COALESCE(o.channel IN ('whatsapp', 'email', 'sms'), false)
              ORDER BY o.created_at, o.id LIMIT v_lim)
            UNION ALL
            (SELECT o.id, o.created_at FROM public.outbox_events AS o
              WHERE o.status = 'PROCESSING'
                AND o.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
                AND o.delivery_started_at IS NULL
                AND o.lease_expires_at IS NOT NULL AND o.lease_expires_at <= now()
                AND NOT COALESCE(o.channel IN ('whatsapp', 'email', 'sms'), false)
              ORDER BY o.created_at, o.id LIMIT v_lim)) u
           ORDER BY u.created_at, u.id
           LIMIT v_lim) s;

  -- 2) cota sobre os candidatos (no máximo v_lim cada): a mensageria até v_cota; os
  --    outros levam o resto; a sobra vai para quem tem fila
  v_tira_out := LEAST(cardinality(v_cand_out), v_lim - LEAST(cardinality(v_cand_msg), v_cota));
  v_tira_msg := LEAST(cardinality(v_cand_msg), v_lim - v_tira_out);

  -- 3) trava só o que vai ser reivindicado: a elegibilidade é repetida no FOR UPDATE
  --    (uma linha que outro worker reivindicou depois da leitura sai sozinha), e o
  --    LIMIT é a cota, então nenhuma linha travada fica de fora do lote
  SELECT coalesce(array_agg(s.id ORDER BY s.created_at, s.id), '{}') INTO v_pega_msg
    FROM (SELECT o.id, o.created_at FROM public.outbox_events AS o
           WHERE o.id = ANY (v_cand_msg)
             AND ((o.status = 'PENDING' AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= now()))
               OR (o.status = 'PROCESSING'
                   AND o.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
                   AND o.delivery_started_at IS NULL AND o.lease_expires_at IS NOT NULL
                   AND o.lease_expires_at <= now()))
             AND COALESCE(o.channel IN ('whatsapp', 'email', 'sms'), false)
           ORDER BY o.created_at, o.id
           LIMIT v_tira_msg
           FOR UPDATE OF o SKIP LOCKED) s;

  SELECT coalesce(array_agg(s.id ORDER BY s.created_at, s.id), '{}') INTO v_pega_out
    FROM (SELECT o.id, o.created_at FROM public.outbox_events AS o
           WHERE o.id = ANY (v_cand_out)
             AND ((o.status = 'PENDING' AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= now()))
               OR (o.status = 'PROCESSING'
                   AND o.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
                   AND o.delivery_started_at IS NULL AND o.lease_expires_at IS NOT NULL
                   AND o.lease_expires_at <= now()))
             AND NOT COALESCE(o.channel IN ('whatsapp', 'email', 'sms'), false)
           ORDER BY o.created_at, o.id
           LIMIT v_tira_out
           FOR UPDATE OF o SKIP LOCKED) s;

  -- 4) reposição: se a concorrência deixou vagas, pega o próximo elegível de qualquer
  --    grupo (mensageria primeiro, como na 2660); só fica menor quando a fila acabou
  v_faltam := v_lim - cardinality(v_pega_msg) - cardinality(v_pega_out);
  IF v_faltam > 0 THEN
    SELECT coalesce(array_agg(s.id ORDER BY s.created_at, s.id), '{}') INTO v_pega_extra
      FROM (SELECT o.id, o.created_at FROM public.outbox_events AS o
             WHERE o.id IN (
                 -- candidatos de cada grupo (um ramo por predicado), ainda não escolhidos
                 SELECT c.id FROM (
                   (SELECT x.id, x.created_at FROM public.outbox_events AS x
                     WHERE x.status = 'PENDING' AND x.next_attempt_at IS NULL
                       AND COALESCE(x.channel IN ('whatsapp', 'email', 'sms'), false)
                       AND NOT (x.id = ANY (v_pega_msg || v_pega_out))
                     ORDER BY x.created_at, x.id LIMIT v_faltam)
                   UNION ALL
                   (SELECT x.id, x.created_at FROM public.outbox_events AS x
                     WHERE x.status = 'PENDING' AND x.next_attempt_at IS NOT NULL
                       AND x.next_attempt_at <= now()
                       AND COALESCE(x.channel IN ('whatsapp', 'email', 'sms'), false)
                       AND NOT (x.id = ANY (v_pega_msg || v_pega_out))
                     ORDER BY x.created_at, x.id LIMIT v_faltam)
                   UNION ALL
                   (SELECT x.id, x.created_at FROM public.outbox_events AS x
                     WHERE x.status = 'PROCESSING'
                       AND x.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
                       AND x.delivery_started_at IS NULL
                       AND x.lease_expires_at IS NOT NULL AND x.lease_expires_at <= now()
                       AND COALESCE(x.channel IN ('whatsapp', 'email', 'sms'), false)
                       AND NOT (x.id = ANY (v_pega_msg || v_pega_out))
                     ORDER BY x.created_at, x.id LIMIT v_faltam)
                   UNION ALL
                   (SELECT x.id, x.created_at FROM public.outbox_events AS x
                     WHERE x.status = 'PENDING' AND x.next_attempt_at IS NULL
                       AND NOT COALESCE(x.channel IN ('whatsapp', 'email', 'sms'), false)
                       AND NOT (x.id = ANY (v_pega_msg || v_pega_out))
                     ORDER BY x.created_at, x.id LIMIT v_faltam)
                   UNION ALL
                   (SELECT x.id, x.created_at FROM public.outbox_events AS x
                     WHERE x.status = 'PENDING' AND x.next_attempt_at IS NOT NULL
                       AND x.next_attempt_at <= now()
                       AND NOT COALESCE(x.channel IN ('whatsapp', 'email', 'sms'), false)
                       AND NOT (x.id = ANY (v_pega_msg || v_pega_out))
                     ORDER BY x.created_at, x.id LIMIT v_faltam)
                   UNION ALL
                   (SELECT x.id, x.created_at FROM public.outbox_events AS x
                     WHERE x.status = 'PROCESSING'
                       AND x.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
                       AND x.delivery_started_at IS NULL
                       AND x.lease_expires_at IS NOT NULL AND x.lease_expires_at <= now()
                       AND NOT COALESCE(x.channel IN ('whatsapp', 'email', 'sms'), false)
                       AND NOT (x.id = ANY (v_pega_msg || v_pega_out))
                     ORDER BY x.created_at, x.id LIMIT v_faltam)
                 ) c)
               AND ((o.status = 'PENDING' AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= now()))
                 OR (o.status = 'PROCESSING'
                     AND o.event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED'::public.domain_event_type
                     AND o.delivery_started_at IS NULL AND o.lease_expires_at IS NOT NULL
                     AND o.lease_expires_at <= now()))
             ORDER BY (CASE WHEN COALESCE(o.channel IN ('whatsapp', 'email', 'sms'), false) THEN 0 ELSE 1 END),
                      o.created_at, o.id
             LIMIT v_faltam
             FOR UPDATE OF o SKIP LOCKED) s;
    v_pega_msg := v_pega_msg || v_pega_extra;
  END IF;

  -- 5) reivindica as travadas
  RETURN QUERY
  UPDATE public.outbox_events AS outbox
     SET status = 'PROCESSING',
         claim_token = gen_random_uuid(),
         claimed_at = transaction_timestamp(),
         lease_expires_at = transaction_timestamp() + interval '2 minutes'
   WHERE outbox.id = ANY (v_pega_msg || v_pega_out)
  RETURNING outbox.*;
END;
$$;
