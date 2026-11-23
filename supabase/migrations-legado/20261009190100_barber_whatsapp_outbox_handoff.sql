-- Resposta humana durável + handoff concorrente/tenant-safe.

CREATE UNIQUE INDEX IF NOT EXISTS domain_events_whatsapp_reply_message_uniq
  ON public.domain_events (aggregate_id, event_type)
  WHERE event_type = 'WHATSAPP_REPLY_REQUESTED'::public.domain_event_type;

CREATE OR REPLACE FUNCTION public.enqueue_whatsapp_reply(
  _conversation_id uuid,
  _message_id uuid,
  _body text,
  _template_id uuid DEFAULT NULL
)
RETURNS TABLE(message_id uuid, event_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$;

REVOKE ALL ON FUNCTION public.enqueue_whatsapp_reply(uuid, uuid, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enqueue_whatsapp_reply(uuid, uuid, text, uuid)
  TO authenticated;

-- Uma conversa só pode ter um responsável humano por vez. A versão anterior
-- sobrescrevia assigned_to, então dois atendentes podiam acreditar que haviam
-- assumido o mesmo cliente.
CREATE OR REPLACE FUNCTION public.assume_conversation(_conversation_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _conversation public.whatsapp_conversations%ROWTYPE;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501'; END IF;

  SELECT * INTO _conversation
    FROM public.whatsapp_conversations
   WHERE id = _conversation_id
   FOR UPDATE;

  IF _conversation.id IS NULL THEN RAISE EXCEPTION 'conversation not found'; END IF;
  IF NOT public.is_shop_staff(_conversation.shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _conversation.status IN ('closed', 'archived') THEN
    RAISE EXCEPTION 'conversation is closed' USING ERRCODE = '55000';
  END IF;
  IF _conversation.assigned_to IS NOT NULL AND _conversation.assigned_to <> _uid THEN
    RAISE EXCEPTION 'conversation already assigned' USING ERRCODE = '55000';
  END IF;

  UPDATE public.whatsapp_conversations
     SET assigned_to = _uid,
         pipeline_status = 'human_active',
         human_requested = false,
         ai_paused_until = GREATEST(COALESCE(ai_paused_until, now()), now() + interval '120 minutes'),
         updated_at = now()
   WHERE id = _conversation_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_conversation(_conversation_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _conversation public.whatsapp_conversations%ROWTYPE;
  _can_override boolean := false;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501'; END IF;

  SELECT * INTO _conversation
    FROM public.whatsapp_conversations
   WHERE id = _conversation_id
   FOR UPDATE;

  IF _conversation.id IS NULL THEN RAISE EXCEPTION 'conversation not found'; END IF;
  IF NOT public.is_shop_staff(_conversation.shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT public.is_shop_owner(_conversation.shop_id, _uid)
      OR EXISTS (
        SELECT 1 FROM public.shop_members sm
         WHERE sm.shop_id = _conversation.shop_id
           AND sm.user_id = _uid
           AND sm.role = 'manager'
      )
    INTO _can_override;

  IF _conversation.assigned_to IS DISTINCT FROM _uid AND NOT _can_override THEN
    RAISE EXCEPTION 'conversation is assigned to another user' USING ERRCODE = '42501';
  END IF;

  UPDATE public.whatsapp_conversations
     SET assigned_to = NULL,
         pipeline_status = 'bot_active',
         human_requested = false,
         ai_paused_until = NULL,
         updated_at = now()
   WHERE id = _conversation_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.assume_conversation(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.release_conversation(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assume_conversation(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_conversation(uuid) TO authenticated, service_role;

-- Troca e auditoria formam uma única transação. Assim a UI nunca recebe erro
-- depois de a troca já ter acontecido, nem existe troca sem trilha de auditoria.
CREATE OR REPLACE FUNCTION public.switch_whatsapp_provider(
  _shop_id uuid,
  _provider text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _previous text;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501'; END IF;
  IF _provider NOT IN ('meta', 'evolution') THEN
    RAISE EXCEPTION 'invalid provider' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_shop_primary_owner(_shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT active_whatsapp_provider INTO _previous
    FROM public.shops WHERE id = _shop_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'shop not found' USING ERRCODE = 'P0002'; END IF;
  IF _previous = _provider THEN RETURN; END IF;

  IF _provider = 'meta' AND NOT EXISTS (
    SELECT 1 FROM public.integration_providers p
     WHERE p.shop_id = _shop_id
       AND p.provider = 'cloud_api'
       AND p.kind = 'whatsapp'
       AND p.enabled = true
       AND NULLIF(p.config ->> 'phone_number_id', '') IS NOT NULL
       AND NULLIF(p.secret_refs ->> 'access_token', '') IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Meta credentials are incomplete' USING ERRCODE = '55000';
  END IF;

  UPDATE public.shops
     SET active_whatsapp_provider = _provider,
         whatsapp_status = 'disconnected'
   WHERE id = _shop_id;

  INSERT INTO public.whatsapp_audit_logs (
    shop_id, user_id, action, provider, metadata
  ) VALUES (
    _shop_id, _uid, 'switch_provider', _provider,
    jsonb_build_object('previous', _previous)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.switch_whatsapp_provider(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.switch_whatsapp_provider(uuid, text) TO authenticated;
