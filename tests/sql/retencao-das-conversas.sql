-- 12 meses contados de CADA mensagem (migração 20261124003367, R64-C), provado executando a função:
--   1. a mensagem vencida sai, a recente fica; o arquivo dela entra na fila de apagamento;
--   2. a conversa que ficou sem mensagem vira linha mínima (sem nome, prévia nem resumo);
--   3. a conversa segurada (segurar_ate no futuro) não é tocada;
--   4. o aviso de atendente com mais de 12 meses sai;
--   5. o navegador não executa a função.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  v_mista uuid;
  v_vazia uuid;
  v_segura uuid;
  v_velha timestamptz := now() - interval '12 months 1 day';
  v_ref text;
  v_caminho text;
  c record;
  r jsonb;
BEGIN
  SELECT s.id INTO v_loja FROM public.shops s ORDER BY s.created_at LIMIT 1;
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'banco local sem loja para o teste';
  END IF;

  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, last_message_preview, ai_memory_summary)
  VALUES (v_loja, '5561900003671', 'Mista', 'recente', 'resumo com a velha')
  RETURNING id INTO v_mista;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, last_message_preview, ai_memory_summary)
  VALUES (v_loja, '5561900003672', 'Vazia', 'velha', 'resumo')
  RETURNING id INTO v_vazia;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, segurar_ate)
  VALUES (v_loja, '5561900003673', 'Segura', now() + interval '1 day')
  RETURNING id INTO v_segura;

  v_caminho := v_loja || '/' || v_vazia || '/foto.jpg';
  v_ref := 'dz23-media:v1:' || rtrim(translate(replace(encode(convert_to(
             jsonb_build_object('version', 1, 'bucket', 'whatsapp-media', 'shopId', v_loja, 'path', v_caminho)::text,
             'utf8'), 'base64'), E'\n', ''), '+/', '-_'), '=');

  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, media_type, media_url, created_at)
  VALUES -- referência estragada: não pode derrubar o lote (a mensagem sai; não há arquivo a apagar)
         (v_mista, v_loja, 'inbound', 'estragada', 'image', 'dz23-media:v1:AAAA', v_velha),
         (v_mista, v_loja, 'inbound', 'velha', NULL, NULL, v_velha),
         -- arquivo de outra conversa: não entra na fila
         (v_mista, v_loja, 'outbound', 'alheia', 'image', 'dz23-media:v1:' || rtrim(translate(replace(encode(convert_to(
            jsonb_build_object('version', 1, 'bucket', 'whatsapp-media', 'shopId', v_loja,
              'path', v_loja || '/' || v_vazia || '/de-outra-conversa.jpg')::text, 'utf8'), 'base64'), E'\n', ''), '+/', '-_'), '='),
          v_velha),
         (v_mista, v_loja, 'inbound', 'recente', NULL, NULL, now()),
         (v_mista, v_loja, 'inbound', 'um dia antes', NULL, NULL, now() - interval '12 months' + interval '1 day'),
         (v_vazia, v_loja, 'inbound', 'velha', 'image', v_ref, v_velha),
         (v_segura, v_loja, 'inbound', 'velha', NULL, NULL, v_velha);
  INSERT INTO public.platform_notifications (kind, severity, title, message, source_shop_id, metadata, created_at)
  VALUES ('whatsapp.human_handoff', 'warning', 'velho', 'x', v_loja,
          jsonb_build_object('conversation_id', v_vazia), v_velha);

  r := public.brizu_apagar_conversas_vencidas(1000);

  IF (SELECT array_agg(body ORDER BY body) FROM public.whatsapp_messages WHERE conversation_id = v_mista)
     IS DISTINCT FROM ARRAY['recente', 'um dia antes'] THEN
    RAISE EXCEPTION '1: só a mensagem vencida deveria sair (%)', r;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.lgpd_arquivos_a_apagar WHERE bucket = 'whatsapp-media' AND caminho = v_caminho) THEN
    RAISE EXCEPTION '1: o arquivo da mensagem vencida não entrou na fila';
  END IF;
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_mista;
  IF c.ai_memory_summary IS NOT NULL OR c.contact_name IS DISTINCT FROM 'Mista'
     OR c.last_message_preview IS DISTINCT FROM 'recente' THEN
    RAISE EXCEPTION '1: conversa com mensagem recente: só o resumo sai (% / %)', c.contact_name, c.ai_memory_summary;
  END IF;
  SELECT * INTO c FROM public.whatsapp_conversations WHERE id = v_vazia;
  IF c IS NULL OR c.contact_name IS NOT NULL OR c.last_message_preview IS NOT NULL OR c.ai_memory_summary IS NOT NULL THEN
    RAISE EXCEPTION '2: a conversa sem mensagem deveria virar linha mínima';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_messages WHERE conversation_id = v_segura) THEN
    RAISE EXCEPTION '3: conversa segurada foi apagada';
  END IF;
  IF EXISTS (SELECT 1 FROM public.platform_notifications WHERE source_shop_id = v_loja AND title = 'velho') THEN
    RAISE EXCEPTION '4: aviso vencido ficou';
  END IF;
  IF (r ->> 'arquivos_sem_rastro')::integer <> 2
     OR EXISTS (SELECT 1 FROM private.lgpd_arquivos_a_apagar WHERE caminho LIKE '%/de-outra-conversa.jpg') THEN
    RAISE EXCEPTION '6: referência estragada e arquivo de outra pasta são contados, não enfileirados (%)', r;
  END IF;
  SELECT * INTO c FROM public.platform_notifications WHERE kind = 'retencao.arquivo_sem_rastro';
  IF c IS NULL OR c.metadata::text ~ '(dz23|de-outra|whatsapp-media)' THEN
    RAISE EXCEPTION '6: a plataforma tem de ser avisada, sem caminho';
  END IF;
  IF has_function_privilege('authenticated', 'public.brizu_apagar_conversas_vencidas(integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_apagar_conversas_vencidas(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION '5: o navegador executa a função de apagar';
  END IF;
END $$;

ROLLBACK;
