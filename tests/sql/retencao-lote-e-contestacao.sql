-- Retenção das conversas (migração 20261124003554), provado executando:
--   1. um estabelecimento com 201 conversas vencidas, todas mais antigas, não impede o outro de ter a dele apagada;
--   2. a conversa segurada (contestação) continua guardada, com as mensagens e o aviso; o aviso das demais sai pela idade.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona_a uuid := gen_random_uuid();
  v_dona_b uuid := gen_random_uuid();
  v_loja_a uuid;
  v_loja_b uuid;
  v_outra uuid;
  v_segurada uuid;
  v_livre uuid;
BEGIN
  -- montagem sem os gatilhos (só as linhas que a retenção lê)
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona_a, 'prova-retencao-a-' || v_dona_a || '@teste.invalid'),
    (v_dona_b, 'prova-retencao-b-' || v_dona_b || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona_a, 'Prova retenção A', 'prova-retencao-a-' || replace(v_dona_a::text, '-', ''))
  RETURNING id INTO v_loja_a;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova retenção B', 'prova-retencao-b-' || replace(v_dona_b::text, '-', ''))
  RETURNING id INTO v_loja_b;
  SET LOCAL session_replication_role = origin;

  -- o A tem 201 conversas, mais antigas que tudo; o B tem uma, mais nova que elas
  WITH novas AS (
    INSERT INTO public.whatsapp_conversations (shop_id, phone)
    SELECT v_loja_a, '55619' || lpad(n::text, 8, '0') FROM generate_series(1, 201) n
    RETURNING id
  )
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
  SELECT id, v_loja_a, 'inbound', 'antiga', now() - interval '20 years' FROM novas;
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (v_loja_b, '5561900003482') RETURNING id INTO v_outra;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
  VALUES (v_outra, v_loja_b, 'inbound', 'antiga', now() - interval '19 years');

  INSERT INTO public.whatsapp_conversations (shop_id, phone, segurar_ate)
  VALUES (v_loja_b, '5561900003483', now() + interval '30 days') RETURNING id INTO v_segurada;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
  VALUES (v_segurada, v_loja_b, 'inbound', 'segurada', now() - interval '21 years');
  INSERT INTO public.whatsapp_conversations (shop_id, phone) VALUES (v_loja_b, '5561900003484') RETURNING id INTO v_livre;

  INSERT INTO public.platform_notifications (kind, severity, title, message, source_shop_id, metadata, created_at)
  VALUES ('whatsapp.human_handoff', 'warning', 'Prova', 'Prova', v_loja_b,
          jsonb_build_object('conversation_id', v_segurada), now() - interval '2 years'),
         ('whatsapp.human_handoff', 'warning', 'Prova', 'Prova', v_loja_b,
          jsonb_build_object('conversation_id', v_livre), now() - interval '2 years');

  PERFORM public.brizu_apagar_conversas_vencidas(4);

  IF EXISTS (SELECT 1 FROM public.whatsapp_messages WHERE conversation_id = v_outra) THEN
    RAISE EXCEPTION '1: o estabelecimento com muita conversa tomou a rodada inteira';
  END IF;
  IF (SELECT count(*) FROM public.whatsapp_messages WHERE shop_id = v_loja_a) >= 201 THEN
    RAISE EXCEPTION '1: nada saiu do estabelecimento com muita conversa';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_messages WHERE conversation_id = v_segurada) THEN
    RAISE EXCEPTION '2: saiu mensagem de conversa segurada';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.platform_notifications WHERE metadata ->> 'conversation_id' = v_segurada::text) THEN
    RAISE EXCEPTION '2: saiu o aviso de conversa segurada';
  END IF;
  IF EXISTS (SELECT 1 FROM public.platform_notifications WHERE metadata ->> 'conversation_id' = v_livre::text) THEN
    RAISE EXCEPTION '2: o aviso vencido de conversa livre ficou';
  END IF;
END $$;

ROLLBACK;
