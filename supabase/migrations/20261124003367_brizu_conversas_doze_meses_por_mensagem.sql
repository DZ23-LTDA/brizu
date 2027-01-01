-- R64-C (003367): a conversa do WhatsApp vive 12 meses CONTADOS DE CADA MENSAGEM (decisão da dona). A rotina diária de limpeza
-- chama a função em lotes. O arquivo da mensagem entra na fila de apagamento que já existe; a conversa que fica sem mensagem vira
-- linha mínima (só estabelecimento e telefone). segurar_ate é a exceção com data de fim (contestação de cartão aberta; quem preenche é a 003310).
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.whatsapp_conversations ADD COLUMN segurar_ate timestamptz;
COMMENT ON COLUMN public.whatsapp_conversations.segurar_ate IS
  'Até quando a conversa não entra no apagamento por prazo (contestação de cartão aberta; quem preenche é a 003310). Sempre com data de fim.';

CREATE INDEX whatsapp_messages_created_at_idx ON public.whatsapp_messages (created_at);

CREATE FUNCTION public.brizu_apagar_conversas_vencidas(_limite integer DEFAULT 1000) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  _prazo constant interval := interval '12 months';
  _lote constant integer := greatest(1, least(coalesce(_limite, 1000), 5000));
  _candidatas uuid[];
  _conversas uuid[];
  _ids uuid[];
  _tocadas uuid[];
  _vazias uuid[];
  _sem_rastro uuid[] := '{}';
  _avisos integer;
  _m record;
  _ref jsonb;
  _caminho text;
  _pasta text;
BEGIN
  SELECT array_agg(DISTINCT x.conversation_id) INTO _candidatas
    FROM (SELECT m.conversation_id
            FROM public.whatsapp_messages m
            JOIN public.whatsapp_conversations c ON c.id = m.conversation_id
           WHERE m.created_at < now() - _prazo
             AND (c.segurar_ate IS NULL OR c.segurar_ate < now())
           ORDER BY m.created_at
           LIMIT _lote) x;

  -- As conversas são travadas ANTES de tudo, em ordem de id. FOR UPDATE briga com a chave estrangeira de quem insere
  -- mensagem: enquanto a trava é nossa, nada entra; a conversa em que alguém está escrevendo agora fica para a próxima
  -- rodada (SKIP LOCKED: sem espera, sem impasse). segurar_ate é conferido de novo na linha travada.
  SELECT array_agg(t.id) INTO _conversas
    FROM (SELECT c.id FROM public.whatsapp_conversations c
           WHERE c.id = ANY (_candidatas)
             AND (c.segurar_ate IS NULL OR c.segurar_ate < now())
           ORDER BY c.id
             FOR UPDATE SKIP LOCKED) t;

  SELECT array_agg(x.id) INTO _ids
    FROM (SELECT m.id FROM public.whatsapp_messages m
           WHERE m.conversation_id = ANY (_conversas) AND m.created_at < now() - _prazo
           ORDER BY m.created_at
           LIMIT _lote
             FOR UPDATE SKIP LOCKED) x;

  -- Só vai para a fila o arquivo da pasta DA CONVERSA (loja da conversa, não a da mensagem): a referência gravada não
  -- autoriza apagar o de outra. Uma a uma: referência estragada não derruba o lote. O que não dá para identificar é
  -- contado e avisado à plataforma (só ids), porque a mensagem some e o arquivo ficaria sem rastro.
  -- URL de fora (mensagem recebida, no provedor) não é arquivo nosso.
  FOR _m IN
    SELECT m.id, m.media_url, c.shop_id AS loja, c.id AS conversa
      FROM public.whatsapp_messages m
      JOIN public.whatsapp_conversations c ON c.id = m.conversation_id
     WHERE m.id = ANY (_ids) AND m.media_url IS NOT NULL AND m.media_url !~* '^https?://'
  LOOP
    BEGIN
      _ref := NULL;
      IF _m.media_url ~ '^dz23-media:v1:[A-Za-z0-9_-]+$' THEN
        _ref := convert_from(decode(rpad(translate(substr(_m.media_url, 15), '-_', '+/'),
                  (ceil((length(_m.media_url) - 14) / 4.0) * 4)::integer, '='), 'base64'), 'utf8')::jsonb;
      END IF;
      _caminho := _ref ->> 'path';
      _pasta := _m.loja::text || '/' || _m.conversa::text || '/';
      IF _ref ->> 'bucket' = 'whatsapp-media' AND starts_with(_caminho, _pasta)
         AND substr(_caminho, length(_pasta) + 1) ~ '^[A-Za-z0-9_-][A-Za-z0-9._-]*$' THEN
        INSERT INTO private.lgpd_arquivos_a_apagar (bucket, caminho) VALUES ('whatsapp-media', _caminho)
        ON CONFLICT (bucket, caminho) DO NOTHING;
      ELSE
        _sem_rastro := _sem_rastro || _m.id;
      END IF;
    EXCEPTION WHEN others THEN
      _sem_rastro := _sem_rastro || _m.id;
    END;
  END LOOP;

  WITH apagadas AS (
    DELETE FROM public.whatsapp_messages WHERE id = ANY (_ids) RETURNING conversation_id
  )
  SELECT array_agg(DISTINCT conversation_id) INTO _tocadas FROM apagadas;

  -- conferido em comando separado, já com a trava
  SELECT array_agg(c.id) INTO _vazias
    FROM public.whatsapp_conversations c
   WHERE c.id = ANY (_tocadas)
     AND NOT EXISTS (SELECT 1 FROM public.whatsapp_messages m WHERE m.conversation_id = c.id);

  -- o resumo da IA foi feito com o que saiu: apaga (é refeito na próxima análise)
  UPDATE public.whatsapp_conversations SET ai_memory_summary = NULL
   WHERE id = ANY (_tocadas) AND ai_memory_summary IS NOT NULL;
  UPDATE public.whatsapp_conversations
     SET contact_name = NULL, last_message_preview = NULL, tags = '{}', unread_count = 0
   WHERE id = ANY (_vazias);

  IF cardinality(_sem_rastro) > 0 THEN
    INSERT INTO public.platform_notifications (kind, severity, title, message, metadata)
    VALUES ('retencao.arquivo_sem_rastro', 'warning', 'Arquivo de conversa sem rastro',
            'Mensagens apagadas por prazo apontavam para um arquivo que não pôde ser identificado.',
            jsonb_build_object('total', cardinality(_sem_rastro), 'mensagens', to_jsonb(_sem_rastro[1:20])));
  END IF;

  DELETE FROM public.platform_notifications
   WHERE kind = 'whatsapp.human_handoff' AND created_at < now() - _prazo;
  GET DIAGNOSTICS _avisos = ROW_COUNT;

  RETURN jsonb_build_object('mensagens', coalesce(cardinality(_ids), 0),
                            'conversas_esvaziadas', coalesce(cardinality(_vazias), 0),
                            'arquivos_sem_rastro', cardinality(_sem_rastro),
                            'avisos', _avisos);
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_apagar_conversas_vencidas(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_apagar_conversas_vencidas(integer) TO service_role;

DO $prova$
BEGIN
  IF has_function_privilege('authenticated', 'public.brizu_apagar_conversas_vencidas(integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_apagar_conversas_vencidas(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a função de apagamento está aberta ao navegador';
  END IF;
END
$prova$;
COMMIT;
