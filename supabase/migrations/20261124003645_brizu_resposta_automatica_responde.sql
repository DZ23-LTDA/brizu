-- Respostas automáticas do WhatsApp passam a responder. A tela gravava as regras em whatsapp_auto_replies e nenhum caminho de
-- mensagem recebida as lia.
--
-- A regra decide na MESMA transação que grava a mensagem do cliente (persist_whatsapp_message_with_sofia_outbox): se ela responde,
-- a Sofia não recebe aquela mensagem, então nunca saem duas respostas. Pela API oficial da Meta a mensagem é gravada antes, e o
-- servidor pergunta em seguida (brizu_resposta_automatica). A entrega é a fila que já existe (WHATSAPP_REPLY_REQUESTED).
--
-- A regra fica calada, e a mensagem segue o caminho de antes, quando: a conversa está com a equipe, pausada ou fechada; o número está
-- bloqueado; o plano não tem WhatsApp ou venceu; a Sofia espera o "sim" de uma proposta; a mensagem é áudio, imagem ou foi apagada; a
-- mesma regra já respondeu nesta conversa na última hora (dois robôs não conversam para sempre); ou a loja passou de 60 por minuto.
--
-- Ordem: depois da 003436 e da 003350, e ANTES do app novo.
-- Rollback: docs/deploy/rollback/20261124003645-desfaz-resposta-automatica-responde.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- sem acento, maiúscula nem pontuação, com um espaço em cada ponta: a comparação é por palavra inteira ("oi" não casa com "depois")
CREATE FUNCTION private.brizu_texto_da_regra(_texto text) RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT ' ' || btrim(regexp_replace(regexp_replace(normalize(lower(coalesce(_texto, '')), NFKD), '[\u0300-\u036f]', '', 'g'),
                                     '[^a-z0-9]+', ' ', 'g')) || ' '
$$;

CREATE FUNCTION private.brizu_regra_casa(_texto text, _palavras text[], _tipo text) RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT private.brizu_texto_da_regra(_texto) AS t) AS m
     CROSS JOIN LATERAL (SELECT private.brizu_texto_da_regra(k) AS p FROM unnest(_palavras) AS k) AS w
     WHERE btrim(w.p) <> ''
       AND CASE _tipo WHEN 'exact' THEN m.t = w.p
                      WHEN 'starts_with' THEN starts_with(m.t, w.p)
                      WHEN 'contains' THEN strpos(m.t, w.p) > 0
                      ELSE false END)
$$;

-- a resposta tem o id tirado da mensagem que a pediu: uma por mensagem, mesmo com reentrega
CREATE FUNCTION private.brizu_id_da_resposta_automatica(_mensagem uuid) RETURNS uuid
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$ SELECT md5('brizu:resposta-automatica:' || _mensagem::text)::uuid $$;

-- a conversa ainda é do atendimento automático? Conferido ao enfileirar e de novo na hora de enviar
CREATE FUNCTION private.brizu_conversa_automatica(_shop_id uuid, _conversation_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.whatsapp_conversations AS c
     WHERE c.id = _conversation_id AND c.shop_id = _shop_id
       AND c.status IN ('open', 'pending') AND c.pipeline_status = 'bot_active'
       AND c.assigned_to IS NULL AND c.human_requested IS NOT TRUE
       AND (c.ai_paused_until IS NULL OR c.ai_paused_until <= now())
       AND public.brizu_numero_bloqueado(_shop_id, c.phone) IS NOT TRUE)
     AND private.brizu_loja_aceita_escrita(_shop_id)
     AND public.brizu_recurso_liberado(_shop_id, 'whatsapp')
$$;

-- Responde o id do envio na fila, ou NULL quando nenhuma regra fala. _decidir = false só procura a resposta que já existe.
CREATE FUNCTION private.brizu_responder_pela_regra(_shop_id uuid, _conversation_id uuid, _mensagem uuid, _decidir boolean) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_id uuid := private.brizu_id_da_resposta_automatica(_mensagem);
  v_fone text;
  v_texto text;
  v_regra record;
  v_vez text;
  v_dado jsonb;
  v_evento uuid;
  v_envio uuid;
BEGIN
  -- duas entregas da mesma mensagem passam uma de cada vez
  SELECT c.phone INTO v_fone FROM public.whatsapp_conversations AS c
   WHERE c.id = _conversation_id AND c.shop_id = _shop_id FOR UPDATE;

  SELECT o.id INTO v_envio
    FROM public.domain_events AS d JOIN public.outbox_events AS o ON o.event_id = d.id AND o.channel = 'whatsapp'
   WHERE d.aggregate_id = v_id AND d.event_type = 'WHATSAPP_REPLY_REQUESTED' AND d.tenant_id = _shop_id;
  IF v_envio IS NOT NULL OR NOT _decidir THEN
    RETURN v_envio;
  END IF;

  SELECT m.body INTO v_texto FROM public.whatsapp_messages AS m
   WHERE m.id = _mensagem AND m.shop_id = _shop_id AND m.conversation_id = _conversation_id
     AND m.direction = 'inbound' AND m.media_type IS NULL AND m.apagada_em IS NULL
     AND m.created_at > now() - interval '15 minutes';
  IF v_texto IS NULL OR private.brizu_conversa_automatica(_shop_id, _conversation_id) IS NOT TRUE
     OR EXISTS (SELECT 1 FROM private.sofia_propostas_whatsapp AS p
                 WHERE p.conversation_id = _conversation_id AND p.situacao = 'pendente' AND p.vence_em > now()) THEN
    RETURN NULL;
  END IF;

  FOR v_regra IN
    SELECT r.id, btrim(r.response_body) AS resposta FROM public.whatsapp_auto_replies AS r
     WHERE r.shop_id = _shop_id AND r.active
       AND length(btrim(r.response_body)) BETWEEN 1 AND 4000
       AND private.brizu_regra_casa(v_texto, r.trigger_keywords, r.match_type)
     ORDER BY r.priority DESC, r.created_at, r.id
  LOOP
    v_vez := 'wa:regra:' || v_regra.id || ':' || _conversation_id;
    IF NOT (SELECT l.allowed FROM public.rate_limit_check(v_vez, 1, 3600) AS l) THEN
      CONTINUE;
    END IF;
    -- o teto da loja conta só o que vai sair; barrada por ele, a regra recebe a vez de volta (a conversa está travada)
    IF NOT (SELECT l.allowed FROM public.rate_limit_check('wa:regra:loja:' || _shop_id, 60, 60) AS l) THEN
      DELETE FROM public.rate_limit_buckets AS b WHERE b.key = v_vez;
      RETURN NULL;
    END IF;

    v_dado := jsonb_build_object('shop_id', _shop_id, 'conversation_id', _conversation_id, 'message_id', v_id,
                                 'to', v_fone, 'text', v_regra.resposta, 'resposta_automatica', true);
    -- o relógio, e não a hora da transação: a resposta aparece depois da mensagem que ela responde
    INSERT INTO public.whatsapp_messages (id, conversation_id, shop_id, direction, body, status, created_at)
    VALUES (v_id, _conversation_id, _shop_id, 'outbound', v_regra.resposta, 'queued', clock_timestamp());
    INSERT INTO public.domain_events (tenant_id, aggregate_type, aggregate_id, event_type, source, idempotency_key, payload)
    VALUES (_shop_id, 'whatsapp_message', v_id, 'WHATSAPP_REPLY_REQUESTED', 'webhook', 'resposta-automatica:' || _mensagem, v_dado)
    RETURNING id INTO v_evento;
    INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
    VALUES (_shop_id, v_evento, 'WHATSAPP_REPLY_REQUESTED', v_id, 'whatsapp', 'PENDING', v_dado)
    RETURNING id INTO v_envio;
    INSERT INTO public.whatsapp_message_logs (shop_id, conversation_id, message_id, kind, level, source, payload)
    VALUES (_shop_id, _conversation_id, v_id, 'resposta_automatica', 'info', 'webhook',
            jsonb_build_object('regra_id', v_regra.id, 'event_id', v_evento));
    RETURN v_envio;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- a mensagem do cliente vale mais que a regra: ela fica gravada e segue o caminho de antes, com o defeito anotado
  INSERT INTO public.whatsapp_message_logs (shop_id, conversation_id, message_id, kind, level, source, payload)
  VALUES (_shop_id, _conversation_id, _mensagem, 'resposta_automatica_falhou', 'error', 'webhook', jsonb_build_object('codigo', SQLSTATE));
  RETURN NULL;
END;
$$;

-- API oficial: a mensagem já está gravada. true = uma regra respondeu
CREATE FUNCTION public.brizu_resposta_automatica(_shop_id uuid, _external_id text) RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT coalesce((SELECT private.brizu_responder_pela_regra(m.shop_id, m.conversation_id, m.id, true) IS NOT NULL
                     FROM public.whatsapp_messages AS m
                    WHERE m.shop_id = _shop_id AND m.external_id = _external_id AND m.direction = 'inbound'), false)
$$;
COMMENT ON FUNCTION public.brizu_resposta_automatica(uuid, text) IS
  'Brizu 3645: põe na fila a resposta da regra que casa com a mensagem recebida, uma por mensagem. Só o servidor.';

-- logo antes do envio: a equipe pode ter assumido, ou a fila pode ter ficado parada
CREATE FUNCTION public.brizu_resposta_automatica_vale(_shop_id uuid, _message_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.whatsapp_messages AS m
     WHERE m.id = _message_id AND m.shop_id = _shop_id AND m.direction = 'outbound'
       AND m.created_at > now() - interval '15 minutes'
       AND private.brizu_conversa_automatica(m.shop_id, m.conversation_id))
$$;
COMMENT ON FUNCTION public.brizu_resposta_automatica_vale(uuid, uuid) IS
  'Brizu 3645: a resposta automática ainda pode sair? Só nos 15 minutos seguintes e com a conversa livre. Só o servidor.';

REVOKE ALL ON FUNCTION private.brizu_texto_da_regra(text), private.brizu_regra_casa(text, text[], text),
  private.brizu_id_da_resposta_automatica(uuid), private.brizu_conversa_automatica(uuid, uuid),
  private.brizu_responder_pela_regra(uuid, uuid, uuid, boolean),
  public.brizu_resposta_automatica(uuid, text), public.brizu_resposta_automatica_vale(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_resposta_automatica(uuid, text), public.brizu_resposta_automatica_vale(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3645: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar('public.persist_whatsapp_message_with_sofia_outbox(uuid,uuid,text,text,text,text,text,text,text,jsonb)',
$de$    INSERT INTO public.sofia_dispatch_outbox ($de$,
$para$    -- a regra da loja responde no lugar da Sofia (3645); outbox_id é então o envio dela. Só a mensagem nova é decidida
    v_outbox_id := private.brizu_responder_pela_regra(p_shop_id, p_conversation_id, v_message_id, v_message_inserted);
    IF v_outbox_id IS NOT NULL THEN
      RETURN QUERY SELECT v_message_id, v_message_inserted, v_outbox_id, v_message_inserted;
      RETURN;
    END IF;

    INSERT INTO public.sofia_dispatch_outbox ($para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
