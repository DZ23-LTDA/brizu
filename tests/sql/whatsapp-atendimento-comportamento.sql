-- Comportamento das funções do atendimento humano do WhatsApp no banco EM VIGOR
-- (correção 11, item 3: substitui conferências de texto do schema em
-- tests/unit/whatsapp-human-operations.test.ts). As funções são CHAMADAS como
-- cada papel (atendente dono, outro atendente, gerente, dona, estranho, sem
-- sessão) com dados criados nesta transação:
--   enqueue_whatsapp_reply  — resposta + evento + outbox numa vez só, idempotente,
--                             só para o atendente que assumiu a conversa;
--   assume_conversation / release_conversation — ninguém rouba a conversa de outro;
--   switch_whatsapp_provider — Meta só com token (o cifrado que a tela grava) e posse do número; troca e audita juntos, sem mexer no status da Evolution.
--
-- O roteiro roda como postgres e emula o usuário com SET ROLE + claims. As
-- funções de papel (is_shop_staff, is_shop_owner, is_shop_primary_owner)
-- liberam session_user = postgres, MAS só quando o usuário consultado não é o
-- logado: chamadas com auth.uid() dão o mesmo resultado nas duas sessões. Uma
-- guarda abaixo exige que as funções do atendimento só as chamem assim.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_loja uuid;
  v_dona uuid;
  v_conv uuid;
  v_loja2 uuid;
  v_dona2 uuid;
  v_conv2 uuid;
  v_fn text;
  v_src text;
  v_total integer;
  v_fieis integer;
BEGIN
  -- guarda da emulação: em CADA função do atendimento, toda chamada
  -- is_shop_*( ... ) tem de ter _uid (o auth.uid() da função) como 2º argumento,
  -- com qualquer espaço, quebra de linha ou conversão de tipo. Chamada com outro
  -- 2º argumento (variável intermediária, outro usuário) reprova: aí a emulação
  -- por SET ROLE deixaria de ser fiel e a prova precisaria da sessão authenticator.
  FOR v_fn IN SELECT unnest(ARRAY[
      'public.enqueue_whatsapp_reply(uuid,uuid,text,uuid)',
      'public.assume_conversation(uuid)',
      'public.release_conversation(uuid)',
      'public.switch_whatsapp_provider(uuid,text)'])
  LOOP
    v_src := (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure(v_fn));
    IF v_src IS NULL THEN RAISE EXCEPTION 'função % não existe (assinatura mudou?)', v_fn; END IF;
    v_total := (SELECT count(*) FROM regexp_matches(v_src, 'is_shop_[a-z_]+\s*\(', 'g'));
    v_fieis := (SELECT count(*) FROM regexp_matches(v_src,
      'is_shop_[a-z_]+\s*\(\s*[a-z_.]+(\s*::\s*uuid)?\s*,\s*_uid(\s*::\s*uuid)?\s*\)', 'g'));
    IF v_total <> v_fieis THEN
      RAISE EXCEPTION '%: % chamada(s) de papel sem _uid como usuário consultado: a emulação por SET ROLE deixa de ser fiel',
        v_fn, v_total - v_fieis;
    END IF;
  END LOOP;

  SELECT s.id, s.owner_id INTO v_loja, v_dona FROM public.shops s
   WHERE s.owner_id IS NOT NULL ORDER BY s.created_at LIMIT 1;
  IF v_loja IS NULL THEN RAISE EXCEPTION 'pré-condição: é precisa uma loja com dona no banco local'; END IF;

  -- quatro pessoas novas: atendente A, atendente B, gerente G e um estranho X
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    ('c0000000-0000-4000-8000-00000000000a', 'atendente-a@teste.invalid', now()),
    ('c0000000-0000-4000-8000-00000000000b', 'atendente-b@teste.invalid', now()),
    ('c0000000-0000-4000-8000-00000000000c', 'gerente@teste.invalid', now()),
    ('c0000000-0000-4000-8000-00000000000d', 'estranho@teste.invalid', now());
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, 'c0000000-0000-4000-8000-00000000000a', 'reception'),
    (v_loja, 'c0000000-0000-4000-8000-00000000000b', 'reception'),
    (v_loja, 'c0000000-0000-4000-8000-00000000000c', 'manager');

  INSERT INTO public.whatsapp_conversations (shop_id, phone, status, pipeline_status)
  VALUES (v_loja, '5511900000001', 'open', 'bot_active') RETURNING id INTO v_conv;

  -- OUTRA loja (outra dona), com conversa própria: ninguém da loja 1 opera nela
  SELECT s.id, s.owner_id INTO v_loja2, v_dona2 FROM public.shops s
   WHERE s.owner_id IS NOT NULL AND s.id <> v_loja AND s.owner_id <> v_dona
   ORDER BY s.created_at LIMIT 1;
  IF v_loja2 IS NULL THEN RAISE EXCEPTION 'pré-condição: é precisa uma segunda loja com outra dona'; END IF;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, status, pipeline_status, assigned_to)
  VALUES (v_loja2, '5511900000002', 'open', 'human_active', NULL) RETURNING id INTO v_conv2;
  PERFORM set_config('brizu_teste.loja2', v_loja2::text, true);
  PERFORM set_config('brizu_teste.conv2', v_conv2::text, true);
  PERFORM set_config('brizu_teste.loja', v_loja::text, true);
  PERFORM set_config('brizu_teste.dona', v_dona::text, true);
  PERFORM set_config('brizu_teste.conv', v_conv::text, true);
END $$;

-- ===== assumir: o estranho não; A assume; B não rouba =====
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-00000000000d', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_msg text;
BEGIN
  PERFORM public.assume_conversation(current_setting('brizu_teste.conv')::uuid);
  RAISE EXCEPTION 'estranho assumiu a conversa';
EXCEPTION WHEN insufficient_privilege THEN
  GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
  IF v_msg <> 'forbidden' THEN RAISE; END IF;
END $$;
RESET ROLE;

SELECT set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-00000000000a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  -- antes de assumir, A não pode responder
  BEGIN
    PERFORM public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv')::uuid,
      'd0000000-0000-4000-8000-000000000001', 'oi', NULL);
    RAISE EXCEPTION 'atendente respondeu sem assumir a conversa';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  PERFORM public.assume_conversation(current_setting('brizu_teste.conv')::uuid);
END $$;
RESET ROLE;
DO $$
DECLARE c record;
BEGIN
  SELECT * INTO STRICT c FROM public.whatsapp_conversations WHERE id = current_setting('brizu_teste.conv')::uuid;
  IF c.assigned_to IS DISTINCT FROM 'c0000000-0000-4000-8000-00000000000a'::uuid
     OR c.pipeline_status IS DISTINCT FROM 'human_active' OR c.human_requested
     OR c.ai_paused_until IS NULL OR c.ai_paused_until < now() + interval '119 minutes' THEN
    RAISE EXCEPTION 'assumir deveria dar o dono, ativar o humano e pausar a IA por 2 h';
  END IF;
END $$;

SELECT set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-00000000000b', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_msg text;
BEGIN
  BEGIN
    PERFORM public.assume_conversation(current_setting('brizu_teste.conv')::uuid);
    RAISE EXCEPTION 'outro atendente roubou a conversa';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'conversation already assigned' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.release_conversation(current_setting('brizu_teste.conv')::uuid);
    RAISE EXCEPTION 'outro atendente soltou a conversa de quem assumiu';
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'conversation is assigned to another user' THEN RAISE; END IF;
  END;
  -- B também não responde na conversa de A
  BEGIN
    PERFORM public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv')::uuid,
      'd0000000-0000-4000-8000-000000000002', 'sou o B', NULL);
    RAISE EXCEPTION 'outro atendente respondeu na conversa de quem assumiu';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
END $$;
RESET ROLE;

-- ===== responder: A, idempotente, mensagem + evento + outbox + log juntos =====
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-00000000000a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r1 record; r2 record; v_msg text;
BEGIN
  -- texto vazio ou grande demais é recusado
  BEGIN
    PERFORM public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv')::uuid,
      'd0000000-0000-4000-8000-000000000003', '   ', NULL);
    RAISE EXCEPTION 'resposta vazia foi aceita';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv')::uuid,
      'd0000000-0000-4000-8000-000000000008', repeat('a', 4001), NULL);
    RAISE EXCEPTION 'resposta com mais de 4000 caracteres foi aceita';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  SELECT * INTO STRICT r1 FROM public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv')::uuid,
    'd0000000-0000-4000-8000-000000000004', '  Olá, tudo bem?  ', NULL);
  -- repetir a MESMA chave não duplica e devolve o mesmo evento
  SELECT * INTO STRICT r2 FROM public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv')::uuid,
    'd0000000-0000-4000-8000-000000000004', '  Olá, tudo bem?  ', NULL);
  IF r1.message_id IS DISTINCT FROM r2.message_id OR r1.event_id IS DISTINCT FROM r2.event_id OR r1.event_id IS NULL THEN
    RAISE EXCEPTION 'repetir a mesma chave deveria devolver a mesma mensagem e o mesmo evento';
  END IF;
  -- a mesma chave com OUTRO texto é conflito (não reaproveita calado)
  BEGIN
    PERFORM public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv')::uuid,
      'd0000000-0000-4000-8000-000000000004', 'outro texto', NULL);
    RAISE EXCEPTION 'a mesma chave com outro texto foi aceita';
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'idempotency key conflict' THEN RAISE; END IF;
  END;
  PERFORM set_config('brizu_teste.evento', r1.event_id::text, true);
END $$;
RESET ROLE;
DO $$
DECLARE m record; v_loja uuid := current_setting('brizu_teste.loja')::uuid;
BEGIN
  SELECT * INTO STRICT m FROM public.whatsapp_messages WHERE id = 'd0000000-0000-4000-8000-000000000004';
  IF m.status IS DISTINCT FROM 'queued' OR m.direction IS DISTINCT FROM 'outbound' OR m.body IS DISTINCT FROM 'Olá, tudo bem?'
     OR m.sent_by IS DISTINCT FROM 'c0000000-0000-4000-8000-00000000000a'::uuid OR m.shop_id IS DISTINCT FROM v_loja THEN
    RAISE EXCEPTION 'a mensagem deveria ficar na fila, de saída, com o texto aparado, de A e da loja';
  END IF;
  IF (SELECT count(*) FROM public.whatsapp_messages WHERE id IN ('d0000000-0000-4000-8000-000000000001',
        'd0000000-0000-4000-8000-000000000002', 'd0000000-0000-4000-8000-000000000003',
        'd0000000-0000-4000-8000-000000000008')) <> 0
     OR EXISTS (SELECT 1 FROM public.domain_events WHERE aggregate_id = 'd0000000-0000-4000-8000-000000000008') THEN
    RAISE EXCEPTION 'uma resposta recusada ficou gravada';
  END IF;
  IF (SELECT count(*) FROM public.domain_events WHERE aggregate_id = 'd0000000-0000-4000-8000-000000000004'
        AND event_type = 'WHATSAPP_REPLY_REQUESTED' AND tenant_id = v_loja
        AND idempotency_key = 'whatsapp-reply:d0000000-0000-4000-8000-000000000004') <> 1
     OR (SELECT count(*) FROM public.outbox_events WHERE event_id = current_setting('brizu_teste.evento')::uuid
        AND channel = 'whatsapp' AND status = 'PENDING' AND tenant_id = v_loja
        AND payload->>'to' = '5511900000001' AND payload->>'text' = 'Olá, tudo bem?') <> 1
     OR (SELECT count(*) FROM public.whatsapp_message_logs WHERE message_id = 'd0000000-0000-4000-8000-000000000004'
        AND kind = 'queue_text') <> 1 THEN
    RAISE EXCEPTION 'deveria haver exatamente um evento, um outbox para o WhatsApp e um log (mesmo repetindo)';
  END IF;
END $$;

-- ===== atomicidade: se a ÚLTIMA gravação (o log) falhar, nada da resposta fica =====
DO $$
BEGIN
  -- restrição temporária (desfeita com a transação) que faz o log da fila falhar
  ALTER TABLE public.whatsapp_message_logs
    ADD CONSTRAINT brizu_teste_falha_log CHECK (kind <> 'queue_text') NOT VALID;
END $$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_restricao text;
BEGIN
  PERFORM public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv')::uuid,
    'd0000000-0000-4000-8000-000000000009', 'vai falhar no log', NULL);
  RAISE EXCEPTION 'a falha forçada no log não aconteceu';
EXCEPTION WHEN check_violation THEN
  GET STACKED DIAGNOSTICS v_restricao = CONSTRAINT_NAME;
  IF v_restricao IS DISTINCT FROM 'brizu_teste_falha_log' THEN RAISE; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  ALTER TABLE public.whatsapp_message_logs DROP CONSTRAINT brizu_teste_falha_log;
  IF EXISTS (SELECT 1 FROM public.whatsapp_messages WHERE id = 'd0000000-0000-4000-8000-000000000009')
     OR EXISTS (SELECT 1 FROM public.domain_events WHERE aggregate_id = 'd0000000-0000-4000-8000-000000000009')
     OR EXISTS (SELECT 1 FROM public.outbox_events WHERE aggregate_id = 'd0000000-0000-4000-8000-000000000009') THEN
    RAISE EXCEPTION 'falha no log deixou mensagem, evento ou outbox gravados (não é atômico)';
  END IF;
END $$;

-- ===== quem assumiu só responde enquanto for da equipe e o atendimento for humano =====
-- (a) a conversa saiu do atendimento humano (ex.: esperando o cliente), com A ainda dono
DO $$
BEGIN
  UPDATE public.whatsapp_conversations SET pipeline_status = 'waiting_customer'
   WHERE id = current_setting('brizu_teste.conv')::uuid;
END $$;
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-00000000000a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv')::uuid,
    'd0000000-0000-4000-8000-000000000005', 'fora do humano', NULL);
  RAISE EXCEPTION 'respondeu fora do atendimento humano';
EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
END $$;
RESET ROLE;
-- (b) A volta ao atendimento humano, mas SAIU da equipe
DO $$
BEGIN
  UPDATE public.whatsapp_conversations SET pipeline_status = 'human_active'
   WHERE id = current_setting('brizu_teste.conv')::uuid;
  DELETE FROM public.shop_members
   WHERE shop_id = current_setting('brizu_teste.loja')::uuid
     AND user_id = 'c0000000-0000-4000-8000-00000000000a';
END $$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_msg text;
BEGIN
  PERFORM public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv')::uuid,
    'd0000000-0000-4000-8000-000000000006', 'já saí da equipe', NULL);
  RAISE EXCEPTION 'quem saiu da equipe respondeu na conversa';
EXCEPTION WHEN insufficient_privilege THEN
  GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
  IF v_msg <> 'forbidden' THEN RAISE; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.whatsapp_messages
              WHERE id IN ('d0000000-0000-4000-8000-000000000005', 'd0000000-0000-4000-8000-000000000006')) THEN
    RAISE EXCEPTION 'resposta recusada ficou gravada';
  END IF;
  -- devolve A à equipe para o resto do roteiro
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (current_setting('brizu_teste.loja')::uuid, 'c0000000-0000-4000-8000-00000000000a', 'reception');
END $$;

-- ===== soltar: o gerente pode soltar a conversa de A; sem sessão nada =====
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-00000000000c', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN PERFORM public.release_conversation(current_setting('brizu_teste.conv')::uuid); END $$;
RESET ROLE;
DO $$
DECLARE c record;
BEGIN
  SELECT * INTO STRICT c FROM public.whatsapp_conversations WHERE id = current_setting('brizu_teste.conv')::uuid;
  IF c.assigned_to IS NOT NULL OR c.pipeline_status IS DISTINCT FROM 'bot_active' OR c.ai_paused_until IS NOT NULL THEN
    RAISE EXCEPTION 'soltar deveria tirar o dono e devolver para a IA';
  END IF;
END $$;
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_msg text;
BEGIN
  PERFORM public.assume_conversation(current_setting('brizu_teste.conv')::uuid);
  RAISE EXCEPTION 'chamada sem sessão assumiu a conversa';
EXCEPTION WHEN insufficient_privilege THEN
  GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
  IF v_msg <> 'not authenticated' THEN RAISE; END IF;
END $$;
RESET ROLE;

-- ===== isolamento entre lojas: a equipe e a dona da loja 1 não operam na loja 2 =====
DO $$
BEGIN
  -- retrato do que existe da loja 2 (conversa, mensagens, eventos, outbox, auditoria, provedor)
  PERFORM set_config('brizu_teste.retrato2', md5(concat_ws('|',
    (SELECT row_to_json(c)::text FROM public.whatsapp_conversations c WHERE c.id = current_setting('brizu_teste.conv2')::uuid),
    (SELECT count(*)::text FROM public.whatsapp_messages WHERE shop_id = current_setting('brizu_teste.loja2')::uuid),
    (SELECT count(*)::text FROM public.domain_events WHERE tenant_id = current_setting('brizu_teste.loja2')::uuid),
    (SELECT count(*)::text FROM public.outbox_events WHERE tenant_id = current_setting('brizu_teste.loja2')::uuid),
    (SELECT count(*)::text FROM public.whatsapp_audit_logs WHERE shop_id = current_setting('brizu_teste.loja2')::uuid),
    (SELECT active_whatsapp_provider FROM public.shops WHERE id = current_setting('brizu_teste.loja2')::uuid))), true);
END $$;
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-00000000000a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_msg text;
BEGIN
  BEGIN
    PERFORM public.assume_conversation(current_setting('brizu_teste.conv2')::uuid);
    RAISE EXCEPTION 'atendente da loja 1 assumiu conversa da loja 2';
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'forbidden' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.enqueue_whatsapp_reply(current_setting('brizu_teste.conv2')::uuid,
      'd0000000-0000-4000-8000-000000000007', 'de outra loja', NULL);
    RAISE EXCEPTION 'atendente da loja 1 respondeu na loja 2';
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'forbidden' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.release_conversation(current_setting('brizu_teste.conv2')::uuid);
    RAISE EXCEPTION 'atendente da loja 1 soltou conversa da loja 2';
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'forbidden' THEN RAISE; END IF;
  END;
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('brizu_teste.dona'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_msg text;
BEGIN
  -- a dona da loja 1 também não troca o provedor da loja 2
  PERFORM public.switch_whatsapp_provider(current_setting('brizu_teste.loja2')::uuid, 'evolution');
  RAISE EXCEPTION 'a dona da loja 1 trocou o provedor da loja 2';
EXCEPTION WHEN insufficient_privilege THEN
  GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
  IF v_msg <> 'forbidden' THEN RAISE; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF md5(concat_ws('|',
    (SELECT row_to_json(c)::text FROM public.whatsapp_conversations c WHERE c.id = current_setting('brizu_teste.conv2')::uuid),
    (SELECT count(*)::text FROM public.whatsapp_messages WHERE shop_id = current_setting('brizu_teste.loja2')::uuid),
    (SELECT count(*)::text FROM public.domain_events WHERE tenant_id = current_setting('brizu_teste.loja2')::uuid),
    (SELECT count(*)::text FROM public.outbox_events WHERE tenant_id = current_setting('brizu_teste.loja2')::uuid),
    (SELECT count(*)::text FROM public.whatsapp_audit_logs WHERE shop_id = current_setting('brizu_teste.loja2')::uuid),
    (SELECT active_whatsapp_provider FROM public.shops WHERE id = current_setting('brizu_teste.loja2')::uuid)))
     IS DISTINCT FROM current_setting('brizu_teste.retrato2') THEN
    RAISE EXCEPTION 'uma operação recusada mexeu na loja 2';
  END IF;
END $$;

-- ===== trocar provedor: só a dona; troca e audita juntos; sem status da Evolution =====
DO $$
BEGIN
  -- status da Evolution conhecido e diferente de qualquer valor que uma troca gravaria
  UPDATE public.shops SET active_whatsapp_provider = 'evolution', whatsapp_status = 'connecting'
   WHERE id = current_setting('brizu_teste.loja')::uuid;
  PERFORM set_config('brizu_teste.status_antes',
    coalesce((SELECT whatsapp_status FROM public.shops WHERE id = current_setting('brizu_teste.loja')::uuid), '<nulo>'), true);
  DELETE FROM public.integration_providers
   WHERE shop_id = current_setting('brizu_teste.loja')::uuid AND kind = 'whatsapp' AND provider = 'cloud_api';
END $$;
-- atendente (não é a dona) não troca
SELECT set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-00000000000a', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.switch_whatsapp_provider(current_setting('brizu_teste.loja')::uuid, 'meta');
  RAISE EXCEPTION 'atendente trocou o provedor';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('brizu_teste.dona'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_msg text;
BEGIN
  -- sem credenciais completas da Meta: recusa e não troca
  BEGIN
    PERFORM public.switch_whatsapp_provider(current_setting('brizu_teste.loja')::uuid, 'meta');
    RAISE EXCEPTION 'trocou para a Meta sem credenciais';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'Meta credentials are incomplete' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.switch_whatsapp_provider(current_setting('brizu_teste.loja')::uuid, 'telegram');
    RAISE EXCEPTION 'provedor inválido foi aceito';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$
BEGIN
  -- como a tela salva hoje: o token só no campo cifrado; aqui ainda sem a posse provada
  INSERT INTO public.integration_providers (shop_id, kind, provider, enabled, config, secret_refs, credentials_enc)
  VALUES (current_setting('brizu_teste.loja')::uuid, 'whatsapp', 'cloud_api', true,
          '{"phone_number_id": "123456", "waba_id": "654321"}', '{"verify_token": "ref-de-teste"}',
          '{"accessToken": "envelope-de-teste"}');
  IF (SELECT active_whatsapp_provider FROM public.shops WHERE id = current_setting('brizu_teste.loja')::uuid) <> 'evolution'
     OR EXISTS (SELECT 1 FROM public.whatsapp_audit_logs WHERE shop_id = current_setting('brizu_teste.loja')::uuid
                 AND action = 'switch_provider' AND user_id = current_setting('brizu_teste.dona')::uuid
                 AND created_at >= now()) THEN
    RAISE EXCEPTION 'uma troca recusada mudou o provedor ou auditou';
  END IF;
END $$;
-- credenciais completas, mas a Meta não confirmou o número: recusa e não troca (o webhook não entregaria)
SET LOCAL ROLE authenticated;
DO $$
DECLARE v_msg text;
BEGIN
  PERFORM public.switch_whatsapp_provider(current_setting('brizu_teste.loja')::uuid, 'meta');
  RAISE EXCEPTION 'trocou para a Meta sem a posse provada do número';
EXCEPTION WHEN object_not_in_prerequisite_state THEN
  GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
  IF v_msg <> 'Meta phone ownership not verified' THEN RAISE; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF (SELECT active_whatsapp_provider FROM public.shops WHERE id = current_setting('brizu_teste.loja')::uuid) <> 'evolution' THEN
    RAISE EXCEPTION 'a recusa por posse mudou o provedor';
  END IF;
  UPDATE public.integration_providers
     SET phone_ownership_verified_at = now(), phone_ownership_waba_id = '654321'
   WHERE shop_id = current_setting('brizu_teste.loja')::uuid AND kind = 'whatsapp' AND provider = 'cloud_api';
END $$;
-- com a posse e o token cifrado (o que a tela grava), troca
SET LOCAL ROLE authenticated;
DO $$ BEGIN PERFORM public.switch_whatsapp_provider(current_setting('brizu_teste.loja')::uuid, 'meta'); END $$;
RESET ROLE;
DO $$
BEGIN
  IF (SELECT active_whatsapp_provider FROM public.shops WHERE id = current_setting('brizu_teste.loja')::uuid) <> 'meta' THEN
    RAISE EXCEPTION 'a dona com credenciais completas deveria trocar para a Meta';
  END IF;
  IF (SELECT count(*) FROM public.whatsapp_audit_logs
       WHERE shop_id = current_setting('brizu_teste.loja')::uuid AND action = 'switch_provider' AND provider = 'meta'
         AND user_id = current_setting('brizu_teste.dona')::uuid AND metadata->>'previous' = 'evolution'
         AND created_at >= now()) <> 1 THEN
    RAISE EXCEPTION 'a troca deveria gravar UMA auditoria com quem trocou e o provedor anterior';
  END IF;
  -- a troca não mexe no status da Evolution (que só o webhook/a sonda gravam)
  IF coalesce((SELECT whatsapp_status FROM public.shops WHERE id = current_setting('brizu_teste.loja')::uuid), '<nulo>')
     IS DISTINCT FROM current_setting('brizu_teste.status_antes') THEN
    RAISE EXCEPTION 'trocar o provedor mexeu no whatsapp_status';
  END IF;
END $$;

DO $$ BEGIN RAISE NOTICE 'atendimento humano do WhatsApp (comportamento) OK'; END $$;

ROLLBACK;
