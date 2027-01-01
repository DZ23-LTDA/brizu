-- R64-C (003369): o telefone, o texto, a legenda e o nome do arquivo de uma mensagem não sobrevivem nas filas de envio (domain_events, outbox_events e
-- dead_letter_events), e a mensagem apagada para todos no WhatsApp perde o conteúdo aqui também.
--   envio concluído: 'to', 'text', 'caption' e 'file_name' saem na hora; falha definitiva: 7 dias (rotina diária);
--   mensagem apagada (12 meses, anonimização, "apagar para todos") e pedido de exclusão: na hora.
-- As linhas e as chaves de idempotência ficam. Nada usa o conteúdo depois do envio: o "Tentar novamente" lê a mensagem.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.whatsapp_messages ADD COLUMN IF NOT EXISTS apagada_em timestamptz;
COMMENT ON COLUMN public.whatsapp_messages.apagada_em IS
  'Quando a mensagem foi apagada para todos no WhatsApp: sem texto e sem arquivo desde então.';

CREATE INDEX IF NOT EXISTS outbox_events_aggregate_idx ON public.outbox_events (aggregate_id);
CREATE INDEX IF NOT EXISTS dead_letter_events_outbox_idx ON public.dead_letter_events (outbox_event_id);

-- as três cópias dos envios pedidos (ids da fila)
CREATE FUNCTION private.brizu_tirar_conteudo(_filas uuid[]) RETURNS void
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  UPDATE public.domain_events d SET payload = d.payload - 'to' - 'text' - 'caption' - 'file_name'
    FROM public.outbox_events o
   WHERE o.id = ANY (_filas) AND d.id = o.event_id AND d.payload ?| ARRAY['to', 'text', 'caption', 'file_name'];
  UPDATE public.outbox_events SET payload = payload - 'to' - 'text' - 'caption' - 'file_name'
   WHERE id = ANY (_filas) AND payload ?| ARRAY['to', 'text', 'caption', 'file_name'];
  UPDATE public.dead_letter_events SET payload = payload - 'to' - 'text' - 'caption' - 'file_name'
   WHERE outbox_event_id = ANY (_filas) AND payload ?| ARRAY['to', 'text', 'caption', 'file_name'];
$$;
REVOKE ALL ON FUNCTION private.brizu_tirar_conteudo(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_envio_concluido() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM private.brizu_tirar_conteudo(ARRAY[NEW.id]);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_envio_concluido() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_envio_concluido AFTER INSERT OR UPDATE OF status ON public.outbox_events
  FOR EACH ROW WHEN (NEW.status = 'DELIVERED')
  EXECUTE FUNCTION private.brizu_envio_concluido();

-- a mensagem (ou o destinatário de campanha) sai ou é apagada para todos: as cópias saem junto
CREATE FUNCTION private.brizu_copias_da_mensagem() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM private.brizu_tirar_conteudo(ARRAY(SELECT o.id FROM public.outbox_events o WHERE o.aggregate_id = OLD.id));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_copias_da_mensagem() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_copias_da_mensagem AFTER DELETE ON public.whatsapp_messages
  FOR EACH ROW EXECUTE FUNCTION private.brizu_copias_da_mensagem();
CREATE TRIGGER brizu_copias_da_mensagem_apagada AFTER UPDATE OF apagada_em ON public.whatsapp_messages
  FOR EACH ROW WHEN (NEW.apagada_em IS NOT NULL)
  EXECUTE FUNCTION private.brizu_copias_da_mensagem();
CREATE TRIGGER brizu_copias_do_destinatario AFTER DELETE ON public.whatsapp_campaign_recipients
  FOR EACH ROW EXECUTE FUNCTION private.brizu_copias_da_mensagem();

-- pedido de exclusão: os envios já encerrados do titular perdem o conteúdo na hora (o que ainda vai sair, ao concluir)
CREATE FUNCTION private.brizu_copias_do_pedido() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM private.brizu_tirar_conteudo(ARRAY(
    SELECT o.id FROM public.outbox_events o
     WHERE o.status NOT IN ('PENDING', 'PROCESSING')
       AND o.aggregate_id IN (SELECT m.id FROM public.whatsapp_messages m
                                JOIN public.whatsapp_conversations c ON c.id = m.conversation_id
                               WHERE c.client_id = NEW.client_id)));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_copias_do_pedido() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_copias_do_pedido AFTER INSERT ON public.lgpd_pedidos_titular
  FOR EACH ROW WHEN (NEW.client_id IS NOT NULL)
  EXECUTE FUNCTION private.brizu_copias_do_pedido();

-- rotina diária: falha definitiva há mais de 7 dias
CREATE FUNCTION public.brizu_limpar_conteudo_dos_envios(_limite integer DEFAULT 1000) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  _filas uuid[];
BEGIN
  SELECT array_agg(x.id) INTO _filas
    FROM (SELECT o.id FROM public.outbox_events o
           WHERE o.status IN ('FAILED', 'DEAD_LETTER')
             AND coalesce(o.processed_at, o.created_at) < now() - interval '7 days'
             AND (o.payload ?| ARRAY['to', 'text', 'caption', 'file_name']
                  OR EXISTS (SELECT 1 FROM public.dead_letter_events d
                              WHERE d.outbox_event_id = o.id AND d.payload ?| ARRAY['to', 'text', 'caption', 'file_name']))
           LIMIT greatest(1, least(coalesce(_limite, 1000), 5000))) x;
  PERFORM private.brizu_tirar_conteudo(coalesce(_filas, '{}'));
  RETURN coalesce(cardinality(_filas), 0);
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_limpar_conteudo_dos_envios(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_limpar_conteudo_dos_envios(integer) TO service_role;

-- "apagar para todos": o servidor chama com o estabelecimento da conexão conferida e o id que o WhatsApp mandou
CREATE FUNCTION public.brizu_apagar_mensagem_para_todos(_shop_id uuid, _external_id text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  _m record;
  _ref jsonb;
  _caminho text;
  _pasta text;
  _n integer := 0;
BEGIN
  IF _shop_id IS NULL OR coalesce(_external_id, '') = '' THEN RETURN 0; END IF;
  FOR _m IN
    SELECT m.id, m.conversation_id, m.body, m.media_url, m.created_at FROM public.whatsapp_messages m
     WHERE m.shop_id = _shop_id AND m.external_id = _external_id AND m.apagada_em IS NULL
       FOR UPDATE
  LOOP
    BEGIN
      IF _m.media_url ~ '^dz23-media:v1:[A-Za-z0-9_-]+$' THEN
        _ref := convert_from(decode(rpad(translate(substr(_m.media_url, 15), '-_', '+/'),
                  (ceil((length(_m.media_url) - 14) / 4.0) * 4)::integer, '='), 'base64'), 'utf8')::jsonb;
        _caminho := _ref ->> 'path';
        _pasta := _shop_id::text || '/' || _m.conversation_id::text || '/';
        IF _ref ->> 'bucket' = 'whatsapp-media' AND starts_with(_caminho, _pasta)
           AND substr(_caminho, length(_pasta) + 1) ~ '^[A-Za-z0-9_-][A-Za-z0-9._-]*$' THEN
          INSERT INTO private.lgpd_arquivos_a_apagar (bucket, caminho) VALUES ('whatsapp-media', _caminho)
          ON CONFLICT (bucket, caminho) DO NOTHING;
        END IF;
      END IF;
    EXCEPTION WHEN others THEN
      RAISE WARNING 'referência de arquivo ilegível na mensagem %', _m.id;
    END;
    UPDATE public.whatsapp_messages SET body = NULL, media_url = NULL, apagada_em = now() WHERE id = _m.id;
    -- a prévia e o resumo da IA podem repetir o texto apagado
    UPDATE public.whatsapp_conversations
       SET ai_memory_summary = NULL,
           -- na última mensagem a prévia sai sempre: ela nem sempre é o começo do texto
           last_message_preview = CASE
             WHEN NOT EXISTS (SELECT 1 FROM public.whatsapp_messages n
                               WHERE n.conversation_id = _m.conversation_id AND n.created_at > _m.created_at)
               OR starts_with(_m.body, rtrim(last_message_preview, '…'))
             THEN 'Mensagem apagada' ELSE last_message_preview END
     WHERE id = _m.conversation_id;
    UPDATE public.whatsapp_message_logs SET payload = '{}', error = NULL WHERE message_id = _m.id;
    _n := _n + 1;
  END LOOP;
  RETURN _n;
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_apagar_mensagem_para_todos(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_apagar_mensagem_para_todos(uuid, text) TO service_role;

-- apagada continua apagada: reentrega do webhook, sincronização ou transcrição atrasada não trazem o conteúdo de volta
CREATE FUNCTION private.brizu_apagada_nao_volta() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  NEW.body := NULL;
  NEW.media_url := NULL;
  NEW.apagada_em := OLD.apagada_em;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_apagada_nao_volta() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_apagada_nao_volta BEFORE UPDATE ON public.whatsapp_messages
  FOR EACH ROW WHEN (OLD.apagada_em IS NOT NULL)
  EXECUTE FUNCTION private.brizu_apagada_nao_volta();

-- Backup restaurado devolve o que tinha sido apagado. Antes de restaurar, exporta-se do banco atual a lista (só ids);
-- depois, reaplica-se, com o app ainda fora do ar (roteiro, item 1.133). Só quem opera o banco executa.
CREATE FUNCTION private.brizu_exportar_apagamentos(_desde timestamptz) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT jsonb_build_object(
    'desde', _desde,
    'contas', coalesce((SELECT jsonb_agg(jsonb_build_object('pedido_id', a.id, 'user_id', a.user_id, 'tipo', a.tipo))
                          FROM public.account_deletion_requests a
                         WHERE a.status = 'concluida' AND a.completed_at >= _desde), '[]'),
    'mensagens', coalesce((SELECT jsonb_agg(jsonb_build_object('shop_id', m.shop_id, 'external_id', m.external_id))
                             FROM public.whatsapp_messages m WHERE m.apagada_em >= _desde), '[]'),
    'fichas', coalesce((SELECT jsonb_agg(jsonb_build_object(
                          'pedido_id', p.id, 'shop_id', p.shop_id, 'client_id', p.client_id, 'ator', p.respondido_por,
                          'user_id', p.user_id, 'prazo_em', p.prazo_em))
                          FROM public.lgpd_pedidos_titular p
                         WHERE p.status = 'anonimizado' AND p.respondido_em >= _desde AND p.client_id IS NOT NULL), '[]'));
$$;
REVOKE ALL ON FUNCTION private.brizu_exportar_apagamentos(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_reaplicar_apagamentos(_lista jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  _i jsonb;
  _pedido uuid;
  _ator uuid;
  _loja record;
  _conta uuid;
  _resultado text;
  _contas integer := 0;
  _mensagens integer := 0;
  _fichas integer := 0;
  -- o que ficou de fora e por quê: quem restaura confere que a soma fecha com a lista
  _contas_ja integer := 0;
  _contas_sem integer := 0;
  _fichas_ja integer := 0;
  _fichas_sem integer := 0;
  _vencidas integer;
  _falhas jsonb := '[]';
BEGIN
  -- contas primeiro: apagar a conta abre de novo, sozinho, o pedido nas fichas dela
  FOR _i IN SELECT * FROM jsonb_array_elements(_lista -> 'contas') LOOP
    _conta := (_i ->> 'user_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = _conta) THEN
      IF EXISTS (SELECT 1 FROM public.account_deletion_requests a
                  WHERE a.user_id = _conta AND a.status = 'concluida') THEN
        _contas_ja := _contas_ja + 1;
      ELSE
        _contas_sem := _contas_sem + 1;
      END IF;
      CONTINUE;
    END IF;
    BEGIN
      SELECT a.id INTO _pedido FROM public.account_deletion_requests a
       WHERE a.user_id = _conta AND a.status = 'pendente';
      IF _pedido IS NULL THEN
        INSERT INTO public.account_deletion_requests (id, user_id, tipo)
        VALUES ((_i ->> 'pedido_id')::uuid, _conta, _i ->> 'tipo')
        ON CONFLICT (id) DO UPDATE SET status = 'pendente', completed_at = NULL
         -- nunca o pedido de outra conta: sem linha, concluir responde 'nao_encontrado' e vira falha
         WHERE account_deletion_requests.user_id = EXCLUDED.user_id
        RETURNING id INTO _pedido;
      END IF;
      -- as mesmas travas da exclusão pela equipe: dona de loja, assinatura viva ou concessão não saem sozinhas
      _resultado := public.concluir_pedido_de_exclusao(_pedido, NULL);
      IF _resultado = 'concluida' THEN
        _contas := _contas + 1;
      ELSE
        _falhas := _falhas || jsonb_build_object('user_id', _conta, 'erro', _resultado);
      END IF;
    EXCEPTION WHEN others THEN
      _falhas := _falhas || jsonb_build_object('user_id', _conta, 'erro', SQLERRM);
    END;
  END LOOP;

  FOR _i IN SELECT * FROM jsonb_array_elements(_lista -> 'mensagens') LOOP
    BEGIN
      _mensagens := _mensagens
        + public.brizu_apagar_mensagem_para_todos((_i ->> 'shop_id')::uuid, _i ->> 'external_id');
    EXCEPTION WHEN others THEN
      _falhas := _falhas || jsonb_build_object('external_id', _i ->> 'external_id', 'erro', SQLERRM);
    END;
  END LOOP;

  FOR _i IN SELECT * FROM jsonb_array_elements(_lista -> 'fichas') LOOP
    -- ficha criada depois do ponto de volta não existe mais: nada a reaplicar
    SELECT s.id, s.name, s.owner_id, c.anonimizada_em INTO _loja
      FROM public.clients c JOIN public.shops s ON s.id = c.shop_id
     WHERE c.id = (_i ->> 'client_id')::uuid;
    IF NOT FOUND THEN
      _fichas_sem := _fichas_sem + 1;
      CONTINUE;
    END IF;
    IF _loja.anonimizada_em IS NOT NULL THEN
      _fichas_ja := _fichas_ja + 1;
      CONTINUE;
    END IF;
    BEGIN
      SELECT p.id INTO _pedido FROM public.lgpd_pedidos_titular p
       WHERE p.client_id = (_i ->> 'client_id')::uuid AND p.status = 'aberto' LIMIT 1;
      IF _pedido IS NULL THEN
        -- sem a conta, o pedido é de origem conta_excluida: o de titular nunca fica aberto sem titular
        INSERT INTO public.lgpd_pedidos_titular (id, user_id, shop_id, loja_nome, client_id, prazo_em, origem)
        SELECT (_i ->> 'pedido_id')::uuid, u.id, _loja.id, _loja.name, (_i ->> 'client_id')::uuid,
               (_i ->> 'prazo_em')::timestamptz, CASE WHEN u.id IS NULL THEN 'conta_excluida' ELSE 'titular' END
          FROM (SELECT) x LEFT JOIN auth.users u ON u.id = (_i ->> 'user_id')::uuid
        ON CONFLICT (id) DO UPDATE SET status = 'aberto', respondido_em = NULL, respondido_por = NULL,
               origem = CASE WHEN lgpd_pedidos_titular.user_id IS NULL THEN 'conta_excluida'
                             ELSE lgpd_pedidos_titular.origem END
         -- nunca o pedido de outra ficha: apagaria a ficha do pedido, e não a da lista
         WHERE lgpd_pedidos_titular.client_id = EXCLUDED.client_id
        RETURNING id INTO _pedido;
      END IF;
      IF _pedido IS NULL THEN
        _falhas := _falhas || jsonb_build_object('client_id', _i ->> 'client_id', 'erro', 'pedido_de_outra_ficha');
        CONTINUE;
      END IF;
      SELECT coalesce((SELECT u.id FROM auth.users u WHERE u.id = (_i ->> 'ator')::uuid), _loja.owner_id) INTO _ator;
      PERFORM public.lgpd_anonimizar_ficha(_ator, _pedido);
      _fichas := _fichas + 1;
    EXCEPTION WHEN others THEN
      _falhas := _falhas || jsonb_build_object('client_id', _i ->> 'client_id', 'erro', SQLERRM);
    END;
  END LOOP;

  -- o que venceu pelo prazo (12 meses) e o conteúdo dos envios encerrados
  LOOP
    _vencidas := coalesce((public.brizu_apagar_conversas_vencidas(1000) ->> 'mensagens')::integer, 0);
    EXIT WHEN _vencidas < 1000;
  END LOOP;
  PERFORM private.brizu_tirar_conteudo(ARRAY(SELECT o.id FROM public.outbox_events o WHERE o.status = 'DELIVERED'));
  PERFORM public.brizu_limpar_conteudo_dos_envios(5000);

  RETURN jsonb_build_object('contas', _contas, 'mensagens', _mensagens, 'fichas', _fichas, 'falhas', _falhas,
    'puladas', jsonb_build_object(
      'contas', jsonb_build_object('ja_apagada', _contas_ja, 'nao_existe_neste_backup', _contas_sem),
      'fichas', jsonb_build_object('ja_apagada', _fichas_ja, 'nao_existe_neste_backup', _fichas_sem)));
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_reaplicar_apagamentos(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- limpeza única do que já está guardado: concluídos, falhas com mais de 7 dias e envios de mensagem que já não existe
SELECT private.brizu_tirar_conteudo(ARRAY(
  SELECT o.id FROM public.outbox_events o
   WHERE o.status = 'DELIVERED'
      OR (o.status IN ('FAILED', 'DEAD_LETTER') AND coalesce(o.processed_at, o.created_at) < now() - interval '7 days')
      OR (o.event_type = 'WHATSAPP_REPLY_REQUESTED'
          AND NOT EXISTS (SELECT 1 FROM public.whatsapp_messages m WHERE m.id = o.aggregate_id))));

DO $prova$
BEGIN
  IF has_function_privilege('authenticated', 'public.brizu_apagar_mensagem_para_todos(uuid, text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_limpar_conteudo_dos_envios(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'funções de apagamento abertas ao navegador';
  END IF;
END
$prova$;
COMMIT;
