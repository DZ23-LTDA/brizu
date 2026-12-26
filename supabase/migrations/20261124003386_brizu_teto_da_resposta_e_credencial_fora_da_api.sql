-- R64-F (V25 e V20): dois limites que só existiam no servidor do app.
--
-- 1) enqueue_whatsapp_reply: o teto de 60 mensagens por minuto por conta (e 240 por loja) ficava só na função do
--    app. A recepção chama a função pela API com a própria sessão e passava dele: gasta a cota do provedor e
--    derruba o número da loja por spam. O teto passa a valer na função, para qualquer caminho.
-- 2) integration_providers: a dona lia pela API credentials_enc (a credencial cifrada), secret_refs e config (que nas
--    linhas antigas têm segredo em texto puro). A leitura do navegador passa a ser por coluna, sem as três; o que a
--    tela do WhatsApp mostra de config (número, WABA e o último aviso) sai do servidor. O servidor (service_role) não muda, nem quem enxerga cada linha (ip_primary_owner_only).
--
-- Coluna nova em integration_providers nasce fora da leitura do navegador: inclua no GRANT se uma tela precisar.
-- Mesma assinatura, mesmo dono e mesma permissão da função (CREATE OR REPLACE): a ACL do corte não muda.
-- Roteiro: item 1.86. Rollback: docs/deploy/rollback/20261124003386-desfaz-teto-da-resposta-e-credencial.sql.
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

  -- o mesmo teto do servidor (whatsapp-inbox.functions.ts), que a chamada direta pela API pulava. Conta só
  -- mensagem nova (repetir o mesmo pedido já voltou acima); passar do teto desfaz a mensagem gravada aqui
  IF NOT (SELECT l.allowed FROM public.rate_limit_check('wa:fila:conta:' || _uid::text, 60, 60) l)
     OR NOT (SELECT l.allowed FROM public.rate_limit_check('wa:fila:loja:' || _conversation.shop_id::text, 240, 60) l) THEN
    RAISE EXCEPTION 'Muitas mensagens em sequência. Aguarde um instante.' USING ERRCODE = 'P0001';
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

REVOKE SELECT ON TABLE public.integration_providers FROM anon, authenticated;
GRANT SELECT (
  id, shop_id, kind, provider, enabled, is_default, last_status, last_checked_at, last_error, usage_count,
  created_at, updated_at, phone_ownership_verified_at, phone_ownership_waba_id, phone_ownership_verified_by
) ON TABLE public.integration_providers TO authenticated;

-- prova: o teto está na função, a permissão é a de antes e as três colunas saíram do navegador
DO $$
DECLARE
  v_fn oid := 'public.enqueue_whatsapp_reply(uuid,uuid,text,uuid)'::regprocedure;
BEGIN
  IF (SELECT prosrc FROM pg_proc WHERE oid = v_fn) NOT LIKE '%wa:fila:conta:%wa:fila:loja:%'
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_fn)
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'R64-F: a resposta do WhatsApp não ficou com o teto e a permissão esperados';
  END IF;
  IF has_column_privilege('authenticated', 'public.integration_providers', 'credentials_enc', 'SELECT')
     OR has_column_privilege('authenticated', 'public.integration_providers', 'secret_refs', 'SELECT')
     OR has_column_privilege('authenticated', 'public.integration_providers', 'config', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.integration_providers', 'last_status', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.integration_providers', 'credentials_enc', 'SELECT') THEN
    RAISE EXCEPTION 'R64-F: a leitura de integration_providers não é a esperada';
  END IF;
END
$$;

COMMIT;
