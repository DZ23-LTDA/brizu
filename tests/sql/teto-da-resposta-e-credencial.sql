-- R64-F (V25 e V20), migração 20261124003386: a recepção chama enqueue_whatsapp_reply direto pela API e o teto de 60
-- mensagens por minuto vale; só a equipe de atendimento responde (o profissional não); a dona não lê a credencial cifrada nem o segredo antigo de integration_providers.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  v_dona uuid;
  v_conv uuid;
BEGIN
  SELECT s.id, s.owner_id INTO v_loja, v_dona FROM public.shops s
   WHERE s.owner_id IS NOT NULL ORDER BY s.created_at LIMIT 1;
  IF v_loja IS NULL THEN RAISE EXCEPTION 'pré-condição: é precisa uma loja com dona no banco local'; END IF;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('c0000000-0000-4000-8000-0000003386aa', 'recepcao-3386@teste.invalid', now());
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, 'c0000000-0000-4000-8000-0000003386aa', 'reception');
  INSERT INTO public.whatsapp_conversations (shop_id, phone, status, pipeline_status, assigned_to)
  VALUES (v_loja, '5511900003386', 'open', 'human_active', 'c0000000-0000-4000-8000-0000003386aa')
  RETURNING id INTO v_conv;
  DELETE FROM public.integration_providers WHERE shop_id = v_loja AND kind = 'whatsapp' AND provider = 'cloud_api';
  INSERT INTO public.integration_providers (shop_id, kind, provider, enabled, last_status, secret_refs, credentials_enc)
  VALUES (v_loja, 'whatsapp', 'cloud_api', false, 'ok', '{"verify_token": "x"}', '{"accessToken": "enc1:x"}');
  PERFORM set_config('brizu_teste.loja', v_loja::text, true);
  PERFORM set_config('brizu_teste.dona', v_dona::text, true);
  PERFORM set_config('brizu_teste.conv', v_conv::text, true);
END $$;

-- ===== o teto vale pela API: 60 passam, a 61ª não, e repetir um pedido já aceito não conta =====
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-0000003386aa', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_conv uuid := current_setting('brizu_teste.conv')::uuid;
  v_id uuid;
  v_msg text;
BEGIN
  FOR i IN 1..60 LOOP
    v_id := ('d0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid;
    PERFORM public.enqueue_whatsapp_reply(v_conv, v_id, 'mensagem ' || i, NULL);
  END LOOP;
  BEGIN
    PERFORM public.enqueue_whatsapp_reply(v_conv, 'd0000000-0000-4000-8000-000000000061', 'a que passa do teto', NULL);
    RAISE EXCEPTION 'FALHOU: a 61ª mensagem no mesmo minuto foi aceita pela API';
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'Muitas mensagens em sequência. Aguarde um instante.' THEN RAISE; END IF;
  END;
  PERFORM public.enqueue_whatsapp_reply(v_conv, v_id, 'mensagem 60', NULL);
END $$;
RESET ROLE;
DO $$
DECLARE v_conv uuid := current_setting('brizu_teste.conv')::uuid;
BEGIN
  IF (SELECT count(*) FROM public.whatsapp_messages WHERE conversation_id = v_conv) <> 60
     OR (SELECT count(*) FROM public.outbox_events WHERE payload ->> 'conversation_id' = v_conv::text) <> 60 THEN
    RAISE EXCEPTION 'FALHOU: a mensagem recusada deixou rastro na conversa ou na fila';
  END IF;
  -- a janela acabou: volta a enviar
  UPDATE public.rate_limit_buckets
     SET window_start = now() - interval '2 minutes', expira_em = now() - interval '1 minute'
   WHERE key LIKE 'wa:fila:%';
END $$;
SET LOCAL ROLE authenticated;
SELECT public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv')::uuid,
  'd0000000-0000-4000-8000-000000000061', 'depois da janela', NULL);
RESET ROLE;

-- ===== quem responde, papel por papel: a conversa está sempre com a própria pessoa, então a recusa é pelo papel =====
DO $$
DECLARE
  v_loja uuid := current_setting('brizu_teste.loja')::uuid;
  v_outra uuid;
  v_conv uuid;
  p record;
  v_id uuid;
  v_veio text;
BEGIN
  CREATE TEMP TABLE pessoas (nome text, id uuid DEFAULT gen_random_uuid(), papel public.member_role, responde boolean) ON COMMIT DROP;
  INSERT INTO pessoas (nome, papel, responde) VALUES
    ('sócia', 'owner', true), ('administração', 'admin', true), ('gerência', 'manager', true), ('recepção', 'reception', true),
    ('profissional', 'professional', false), ('ex-recepção', 'reception', false), ('cliente', NULL, false),
    ('conta sem vínculo', NULL, false), ('dona de outro', NULL, false), ('recepção de outro', NULL, false);
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT id, 'prova-3386-' || id || '@teste.invalid', now() FROM pessoas;
  INSERT INTO pessoas (nome, id, responde) VALUES ('dona', current_setting('brizu_teste.dona')::uuid, true);
  INSERT INTO public.shop_members (shop_id, user_id, role) SELECT v_loja, id, papel FROM pessoas WHERE papel IS NOT NULL;
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = (SELECT id FROM pessoas WHERE nome = 'ex-recepção');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  SELECT v_loja, 'Cliente 3386', '11900003387', id FROM pessoas WHERE nome = 'cliente';
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  SELECT ARRAY['barbearia'], id, 'Prova 3386 B', 'prova-3386-b-' || id, now() + interval '10 days' FROM pessoas WHERE nome = 'dona de outro' RETURNING id INTO v_outra;
  INSERT INTO public.shop_members (shop_id, user_id, role) SELECT v_outra, id, 'reception' FROM pessoas WHERE nome = 'recepção de outro';
  INSERT INTO public.whatsapp_conversations (shop_id, phone, status, pipeline_status)
  VALUES (v_loja, '5511900003387', 'open', 'human_active') RETURNING id INTO v_conv;
  FOR p IN SELECT * FROM pessoas LOOP
    UPDATE public.whatsapp_conversations SET assigned_to = p.id WHERE id = v_conv;
    v_id := gen_random_uuid();
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p.id, 'role', 'authenticated')::text, true);
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM public.enqueue_whatsapp_reply(v_conv, v_id, 'prova', NULL);
      v_veio := 'passou';
    EXCEPTION WHEN insufficient_privilege THEN v_veio := SQLERRM;
    END;
    RESET ROLE;
    -- o CASE vai entre parênteses: sem eles o plpgsql toma o THEN dele como o do IF
    IF v_veio IS DISTINCT FROM (CASE WHEN p.responde THEN 'passou' ELSE 'forbidden' END)
       OR EXISTS (SELECT 1 FROM public.whatsapp_messages WHERE id = v_id) IS DISTINCT FROM p.responde THEN
      RAISE EXCEPTION 'FALHOU: responder como %: %', p.nome, v_veio;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public.enqueue_whatsapp_reply(uuid, uuid, text, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: quem não entrou chama enqueue_whatsapp_reply';
  END IF;
END $$;

-- ===== a credencial não sai pela API: nem com a dona, coluna a coluna ou com select * =====
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('brizu_teste.dona'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_loja uuid := current_setting('brizu_teste.loja')::uuid;
  v_colunas text;
  v_status text;
BEGIN
  FOREACH v_colunas IN ARRAY ARRAY['credentials_enc', 'secret_refs', 'config', '*'] LOOP
    BEGIN
      EXECUTE format('SELECT %s FROM public.integration_providers WHERE shop_id = %L', v_colunas, v_loja);
      RAISE EXCEPTION 'FALHOU: a dona leu % pela API', v_colunas;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  -- o que os cartões mostram continua legível
  SELECT last_status INTO STRICT v_status FROM public.integration_providers
   WHERE shop_id = v_loja AND kind = 'whatsapp' AND provider = 'cloud_api';
  IF v_status IS DISTINCT FROM 'ok' THEN RAISE EXCEPTION 'FALHOU: a dona não leu a situação da integração'; END IF;
END $$;
RESET ROLE;

ROLLBACK;
