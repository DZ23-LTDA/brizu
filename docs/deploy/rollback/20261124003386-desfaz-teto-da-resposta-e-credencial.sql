-- Rollback da 20261124003386 (teto da resposta do WhatsApp na função e credencial fora da API). ATENÇÃO: a chamada
-- direta pela API volta a passar do teto por minuto, e a dona volta a poder ler a credencial cifrada. Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.enqueue_whatsapp_reply(_conversation_id uuid, _message_id uuid, _body text, _template_id uuid DEFAULT NULL::uuid) RETURNS TABLE(message_id uuid, event_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  _uid uuid := auth.uid();
  _conversation public.whatsapp_conversations%ROWTYPE;
  _event_id uuid;
  _inserted integer;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;
  IF _message_id IS NULL OR length(btrim(COALESCE(_body, ''))) = 0 OR length(_body) > 4000 THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO _conversation
    FROM public.whatsapp_conversations
   WHERE id = _conversation_id
   FOR UPDATE;

  IF _conversation.id IS NULL THEN
    RAISE EXCEPTION 'conversation not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.is_shop_staff(_conversation.shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _conversation.pipeline_status <> 'human_active'
     OR _conversation.assigned_to IS DISTINCT FROM _uid THEN
    RAISE EXCEPTION 'conversation must be assumed by the current user'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.whatsapp_messages (
    id, conversation_id, shop_id, direction, body, template_id, status, sent_by
  ) VALUES (
    _message_id, _conversation.id, _conversation.shop_id, 'outbound',
    btrim(_body), _template_id, 'queued', _uid
  )
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS _inserted = ROW_COUNT;

  IF _inserted = 0 THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.whatsapp_messages m
       WHERE m.id = _message_id
         AND m.conversation_id = _conversation.id
         AND m.shop_id = _conversation.shop_id
         AND m.sent_by = _uid
         AND m.body = btrim(_body)
    ) THEN
      RAISE EXCEPTION 'idempotency key conflict' USING ERRCODE = '23505';
    END IF;

    SELECT d.id INTO _event_id
      FROM public.domain_events d
     WHERE d.aggregate_id = _message_id
       AND d.event_type = 'WHATSAPP_REPLY_REQUESTED'::public.domain_event_type;
    RETURN QUERY SELECT _message_id, _event_id;
    RETURN;
  END IF;

  INSERT INTO public.domain_events (
    tenant_id, aggregate_type, aggregate_id, event_type, source,
    idempotency_key, payload
  ) VALUES (
    _conversation.shop_id, 'whatsapp_message', _message_id,
    'WHATSAPP_REPLY_REQUESTED'::public.domain_event_type, 'admin',
    'whatsapp-reply:' || _message_id::text,
    jsonb_build_object(
      'shop_id', _conversation.shop_id,
      'conversation_id', _conversation.id,
      'message_id', _message_id,
      'to', _conversation.phone,
      'text', btrim(_body)
    )
  ) RETURNING id INTO _event_id;

  INSERT INTO public.outbox_events (
    tenant_id, event_id, event_type, aggregate_id, channel, status, payload
  ) VALUES (
    _conversation.shop_id, _event_id,
    'WHATSAPP_REPLY_REQUESTED'::public.domain_event_type,
    _message_id, 'whatsapp', 'PENDING',
    jsonb_build_object(
      'shop_id', _conversation.shop_id,
      'conversation_id', _conversation.id,
      'message_id', _message_id,
      'to', _conversation.phone,
      'text', btrim(_body)
    )
  );

  INSERT INTO public.whatsapp_message_logs (
    shop_id, conversation_id, message_id, kind, level, source, payload
  ) VALUES (
    _conversation.shop_id, _conversation.id, _message_id,
    'queue_text', 'info', 'server_fn', jsonb_build_object('event_id', _event_id)
  );

  RETURN QUERY SELECT _message_id, _event_id;
END;
$$;

-- o REVOKE na tabela tira também a leitura por coluna que a migração deu
REVOKE SELECT ON TABLE public.integration_providers FROM authenticated;
GRANT SELECT ON TABLE public.integration_providers TO authenticated;

COMMIT;
