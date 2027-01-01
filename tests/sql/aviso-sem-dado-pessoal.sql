-- Aviso de "pediu atendente" sem dado do cliente (migração 20261124003361, R64-C), provado executando o gatilho em vigor:
--   1. a mensagem com nome, CPF e telefone gera o aviso, mas o aviso guarda só a referência à conversa;
--   2. a fila da Sofia encerrada não guarda o texto da confirmação.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  v_conv uuid;
  v_msg uuid;
  v_fila uuid;
  a record;
  f record;
  g jsonb;
BEGIN
  SELECT s.id INTO v_loja FROM public.shops s ORDER BY s.created_at LIMIT 1;
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'banco local sem loja para o teste';
  END IF;

  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, status, pipeline_status)
  VALUES (v_loja, '5561900003361', 'Fulana de Teste', 'open', 'bot_active')
  RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  VALUES (v_conv, v_loja, 'inbound', 'quero falar com um atendente, meu CPF é 000.111.222-33')
  RETURNING id INTO v_msg;

  SELECT * INTO a FROM public.platform_notifications
   WHERE kind = 'whatsapp.human_handoff' AND metadata->>'conversation_id' = v_conv::text;
  IF a IS NULL THEN
    RAISE EXCEPTION '1: o pedido de atendente deveria gerar aviso';
  END IF;
  IF a.metadata <> jsonb_build_object('conversation_id', v_conv)
     OR coalesce(a.message, '') || a.title ~ '(Fulana|5561900003361|CPF|111\.222)' THEN
    RAISE EXCEPTION '1: o aviso guarda dado do cliente: % / %', a.message, a.metadata;
  END IF;

  -- 2. fila: enquanto pendente a confirmação fica; encerrada, sai
  INSERT INTO public.sofia_dispatch_outbox (shop_id, conversation_id, message_id, idempotency_key, payload)
  VALUES (v_loja, v_conv, v_msg, 'teste:3361',
          '{"event":"messages.upsert","instance":"i","data":{"key":{"id":"x","remoteJid":"5561900003361@s.whatsapp.net"},"pushName":"Fulana","message":{"conversation":"meu CPF"}},"confirmacao_pendente":{"texto":"Marcado, Fulana"}}')
  RETURNING id INTO v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload->'data' <> '{"key":{"id":"x"}}'::jsonb THEN
    RAISE EXCEPTION '2: a fila guarda dado do evento: %', f.payload;
  END IF;
  IF f.payload->'citadas' IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION '2: evento sem citação tem de guardar citadas = []: %', f.payload;
  END IF;
  -- campo inventado não passa (lista de permissão), no INSERT e no UPDATE
  UPDATE public.sofia_dispatch_outbox
     SET payload = payload || '{"novo":"5561900003361","data":{"key":{"id":"x","novo":"5561900003361"},"novo":"Fulana"}}'::jsonb
   WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF (f.payload - 'confirmacao_pendente')::text ~ '(novo|Fulana|5561900003361)' THEN
    RAISE EXCEPTION '2: campo fora da lista ficou na fila: %', f.payload;
  END IF;

  -- citadas, 1: a lista que o webhook mandou fica, cada id conferido; fora do formato vira 'invalido'
  UPDATE public.sofia_dispatch_outbox
     SET payload = jsonb_set(payload, '{citadas}', '[{"stanzaId":"b-2","participant":"5561900003361"},{"stanzaId":"Fulana da Silva"},{"stanzaId":"a.1"}]')
   WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload->'citadas' IS DISTINCT FROM '[{"stanzaId":"b-2"},{"stanzaId":"invalido"},{"stanzaId":"a.1"}]'::jsonb THEN
    RAISE EXCEPTION '2: lista de citadas: %', f.payload;
  END IF;
  -- um segundo UPDATE não muda nada
  g := f.payload;
  UPDATE public.sofia_dispatch_outbox SET payload = payload WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload <> g THEN
    RAISE EXCEPTION '2: segundo UPDATE mudou a linha: % -> %', g, f.payload;
  END IF;

  -- citadas, 2: evento inteiro (legado): só o id citado, em qualquer nível; texto no lugar do id vira 'invalido'
  UPDATE public.sofia_dispatch_outbox
     SET payload = '{"data":{"key":{"id":"x"},"message":{"extendedTextMessage":{"text":"sim","contextInfo":{"stanzaId":"cit-1","participant":"5561900003361"}}}}}'
   WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload IS DISTINCT FROM '{"data":{"key":{"id":"x"}},"citadas":[{"stanzaId":"cit-1"}]}'::jsonb THEN
    RAISE EXCEPTION '2: a citação do evento inteiro tem de ficar (e só ela): %', f.payload;
  END IF;
  UPDATE public.sofia_dispatch_outbox
     SET payload = '{"data":{"messages":[{"message":{"x":{"contextInfo":{"stanzaId":"ligue 5561 90000"}}}}]}}'
   WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload->'citadas' IS DISTINCT FROM '[{"stanzaId":"invalido"}]'::jsonb THEN
    RAISE EXCEPTION '2: id fora do formato não pode sumir nem ficar: %', f.payload;
  END IF;

  -- mensagem citada sem id, sozinha ou ao lado de outra com id: não se sabe qual foi
  UPDATE public.sofia_dispatch_outbox
     SET payload = '{"data":{"message":{"extendedTextMessage":{"contextInfo":{"quotedMessage":{"conversation":"a"}}}}}}'
   WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload->'citadas' IS DISTINCT FROM '[{"stanzaId":"invalido"}]'::jsonb THEN
    RAISE EXCEPTION '2: citação sem id: %', f.payload;
  END IF;
  UPDATE public.sofia_dispatch_outbox
     SET payload = '{"data":{"messages":[{"message":{"a":{"contextInfo":{"stanzaId":"X","quotedMessage":{}}}}},{"message":{"b":{"contextInfo":{"quotedMessage":{}}}}}]}}'
   WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload->'citadas' IS DISTINCT FROM '[{"stanzaId":"X"},{"stanzaId":"invalido"}]'::jsonb THEN
    RAISE EXCEPTION '2: citação sem id ao lado de outra com id: %', f.payload;
  END IF;
  -- a mesma citação com id não vira 'invalido'
  UPDATE public.sofia_dispatch_outbox
     SET payload = '{"data":{"message":{"a":{"contextInfo":{"stanzaId":"X","quotedMessage":{}}}}}}'
   WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload->'citadas' IS DISTINCT FROM '[{"stanzaId":"X"}]'::jsonb THEN
    RAISE EXCEPTION '2: citação com id: %', f.payload;
  END IF;

  -- citadas, 3: sem lista e sem a mensagem, a chave não é criada (a ausência continua sendo falta de prova)
  UPDATE public.sofia_dispatch_outbox SET payload = '{"data":{"key":{"id":"x"}}}' WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload ? 'citadas' THEN
    RAISE EXCEPTION '2: citadas criada sem evidência: %', f.payload;
  END IF;
  UPDATE public.sofia_dispatch_outbox
     SET payload = '{"citadas":null,"data":{"key":{"id":"x"},"message":{"conversation":"sim"}}}' WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload ? 'citadas' THEN
    RAISE EXCEPTION '2: citadas nula virou prova: %', f.payload;
  END IF;
  UPDATE public.sofia_dispatch_outbox
     SET payload = '{"citadas":"texto","data":{"key":{"id":"x"},"message":{"conversation":"sim"}}}' WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload ? 'citadas' THEN
    RAISE EXCEPTION '2: citadas em texto virou prova: %', f.payload;
  END IF;
  UPDATE public.sofia_dispatch_outbox
     SET payload = '{"event":"messages.upsert","data":{"key":{"id":"x"}},"confirmacao_pendente":{"texto":"Marcado"}}'
   WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF NOT f.payload ? 'confirmacao_pendente' THEN
    RAISE EXCEPTION '2: item pendente tem de guardar a confirmação a reenviar';
  END IF;
  UPDATE public.sofia_dispatch_outbox SET status = 'dead', last_error = 'x' WHERE id = v_fila;
  SELECT * INTO f FROM public.sofia_dispatch_outbox WHERE id = v_fila;
  IF f.payload ? 'confirmacao_pendente' THEN
    RAISE EXCEPTION '2: item encerrado não pode guardar o texto da confirmação: %', f.payload;
  END IF;
END $$;

ROLLBACK;
