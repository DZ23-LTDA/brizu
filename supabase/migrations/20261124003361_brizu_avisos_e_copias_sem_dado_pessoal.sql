-- R64-C (003361, parte 1): o aviso "pediu atendente" deixa de guardar telefone, nome e texto do cliente; o que já estava gravado
-- em avisos, registros do WhatsApp e fila da Sofia é limpo (o texto apagado NÃO volta); a fila encerrada não guarda a confirmação.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- Mesma função do schema inicial (regra da 001680), trocando só o conteúdo do aviso.
CREATE OR REPLACE FUNCTION public.detect_human_handoff() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _txt text;
  _conv record;
BEGIN
  IF NEW.direction <> 'inbound' OR NEW.body IS NULL THEN
    RETURN NEW;
  END IF;

  _txt := lower(translate(
    COALESCE(NEW.body, ''),
    'áàãâäéèêëíìîïóòõôöúùûüçÁÀÃÂÄÉÈÊËÍÌÎÏÓÒÕÔÖÚÙÛÜÇ',
    'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC'
  ));

  IF _txt ~ '(falar|fala|chama|chamar|quero|preciso|passa|passar|transferir|transfere|atendimento|suporte).*(humano|atendente|pessoa|responsavel|gerente|dono)'
     OR _txt ~ '(humano|atendente|gerente|responsavel)'
     OR _txt = 'suporte' THEN
    UPDATE public.whatsapp_conversations
       SET human_requested = true,
           human_requested_at = COALESCE(human_requested_at, now()),
           ai_paused_until = GREATEST(COALESCE(ai_paused_until, now()), now() + interval '120 minutes'),
           priority = CASE WHEN priority IN ('critico','alto') THEN priority ELSE 'alto' END,
           pipeline_status = CASE WHEN pipeline_status = 'closed' THEN pipeline_status ELSE 'waiting_customer' END,
           updated_at = now()
     WHERE id = NEW.conversation_id
     RETURNING id, shop_id INTO _conv;

    IF _conv.id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
          FROM public.platform_notifications pn
         WHERE pn.kind = 'whatsapp.human_handoff'
           AND pn.source_shop_id = _conv.shop_id
           AND pn.metadata->>'conversation_id' = _conv.id::text
           AND pn.created_at > now() - interval '10 minutes'
      ) THEN
        INSERT INTO public.platform_notifications(kind, severity, title, message, source_shop_id, metadata)
        VALUES (
          'whatsapp.human_handoff',
          'warning',
          'Cliente pediu atendente humano',
          'Um cliente pediu para falar com um atendente no WhatsApp.',
          _conv.shop_id,
          jsonb_build_object('conversation_id', _conv.id)
        );
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- A fila guarda só o que alguém lê (lista de PERMISSÃO: campo novo do provedor não passa). event e instance vão à central; key.id
-- identifica a mensagem; confirmacao_pendente só enquanto há o que reenviar. citadas (formato da 003350): os ids das mensagens que
-- o cliente citou, para um "sim" em cima de OUTRA mensagem não confirmar. Lista que já veio é conferida e fica; com o evento
-- inteiro é montada aqui ([] = não citou); sem um nem outro a chave não nasce, e a 003350 recusa. {} continua {}.
CREATE FUNCTION public.brizu_sofia_fila_encerrada_sem_texto() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  _formato constant text := '^[A-Za-z0-9._:-]{1,128}$';
  _de jsonb := NEW.payload;
  _para jsonb := '{}'::jsonb;
  _citadas jsonb;
BEGIN
  IF jsonb_typeof(_de -> 'event') = 'string' THEN _para := _para || jsonb_build_object('event', _de -> 'event'); END IF;
  IF jsonb_typeof(_de -> 'instance') = 'string' THEN _para := _para || jsonb_build_object('instance', _de -> 'instance'); END IF;
  IF _de ? 'data' THEN
    _para := _para || jsonb_build_object('data', CASE WHEN jsonb_typeof(_de #> '{data,key,id}') = 'string'
               THEN jsonb_build_object('key', jsonb_build_object('id', _de #> '{data,key,id}')) ELSE '{}'::jsonb END);
  END IF;
  IF jsonb_typeof(_de -> 'citadas') = 'array' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('stanzaId', CASE
             WHEN jsonb_typeof(c.item -> 'stanzaId') = 'string' AND c.item ->> 'stanzaId' ~ _formato THEN c.item ->> 'stanzaId'
             ELSE 'invalido' END) ORDER BY c.n), '[]'::jsonb) INTO _citadas
      FROM jsonb_array_elements(_de -> 'citadas') WITH ORDINALITY AS c(item, n);
  -- citadas presente e sem ser lista (nulo, texto) é falta de prova: não se monta nada no lugar
  ELSIF NOT _de ? 'citadas' AND (_de #> '{data,message}' IS NOT NULL OR _de #> '{data,messages}' IS NOT NULL) THEN
    SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('stanzaId', CASE
             WHEN jsonb_typeof(q.id) = 'string' AND q.id #>> '{}' ~ _formato THEN q.id #>> '{}' ELSE 'invalido' END)), '[]'::jsonb)
      INTO _citadas
      FROM jsonb_path_query(_de, '$.**.stanzaId') AS q(id);
    -- mensagem citada sem id: não dá para saber qual foi
    IF jsonb_path_exists(_de, '$.** ? (exists(@.quotedMessage) && !(exists(@.stanzaId)))') THEN
      _citadas := _citadas || '[{"stanzaId": "invalido"}]'::jsonb;
    END IF;
  END IF;
  IF _citadas IS NOT NULL THEN _para := _para || jsonb_build_object('citadas', _citadas); END IF;
  IF NEW.status NOT IN ('succeeded', 'dead') AND _de ? 'confirmacao_pendente' THEN
    _para := _para || jsonb_build_object('confirmacao_pendente', _de -> 'confirmacao_pendente');
  END IF;
  NEW.payload := _para;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_sofia_fila_encerrada_sem_texto() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_sofia_fila_encerrada_sem_texto BEFORE INSERT OR UPDATE ON public.sofia_dispatch_outbox
  FOR EACH ROW EXECUTE FUNCTION public.brizu_sofia_fila_encerrada_sem_texto();

-- LIMPEZA DO QUE JÁ ESTAVA GRAVADO
UPDATE public.platform_notifications
   SET message = 'Um cliente pediu para falar com um atendente no WhatsApp.',
       metadata = jsonb_strip_nulls(jsonb_build_object('conversation_id', metadata->'conversation_id'))
 WHERE kind = 'whatsapp.human_handoff';

UPDATE public.whatsapp_message_logs SET payload = '{}'::jsonb, error = NULL
 WHERE (payload IS NOT NULL AND payload <> '{}'::jsonb) OR error IS NOT NULL;

-- a mesma regra do gatilho vale para o legado: tocar a linha basta
UPDATE public.sofia_dispatch_outbox
   SET payload = payload,
       last_error = CASE WHEN status IN ('succeeded', 'dead') THEN NULL ELSE last_error END
 WHERE payload <> '{}'::jsonb OR (status IN ('succeeded', 'dead') AND last_error IS NOT NULL);

DO $prova$
BEGIN
  IF EXISTS (SELECT 1 FROM public.platform_notifications
              WHERE kind = 'whatsapp.human_handoff' AND metadata - 'conversation_id' <> '{}'::jsonb) THEN
    RAISE EXCEPTION 'sobrou aviso de atendente com dado além da conversa';
  END IF;
  IF pg_get_functiondef('public.detect_human_handoff()'::regprocedure) ~ '(contact_name|''phone''|''preview'')' THEN
    RAISE EXCEPTION 'detect_human_handoff ainda escreve dado do cliente no aviso';
  END IF;
END
$prova$;
COMMIT;
