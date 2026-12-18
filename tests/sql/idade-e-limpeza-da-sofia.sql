-- Prova da migração 20261124002960 (R50): idade máxima permanente da fila da
-- Sofia e limpeza diária das tabelas dela.
--   1. privilégios: a limpeza e os prazos são privados; agendar e a saúde, só o
--      service_role;
--   2. idade: o claim mata (SOFIA_EXPIRADA_POR_IDADE) o pendente, a nova
--      tentativa (mesmo com a próxima tentativa no futuro) e a vez vencida
--      recebidos há mais de 15 min; pega o recente; não toca a entrega viva;
--      a mensagem do cliente fica (Atendimento);
--   2b. o prazo na hora do envio: pega no prazo e com a vez viva, passados
--      os 15 min o envio é recusado e a linha morre por idade;
--   3. reentrega tardia da Evolution depois do payload zerado: a linha fica,
--      não enfileira de novo (sem resposta dupla) e o payload segue {};
--   4. limpeza: com a fila parada (sem claim), a pendente velha morre por idade;
--      payload zerado só em entregue/morta recebida há mais de 7 dias;
--      confirmações usadas ou vencidas há mais de 30 dias saem; o desligado
--      não roda (conversa da equipe antiga fica);
--   5. cada item desligado roda sem erro quando ligado (as 10 cleanup_sofia_*
--      nunca tinham rodado);
--   6. rotina única com o comando exato e a saúde com o estado real.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

-- 1. privilégios
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_agendar_limpeza_sofia()',
    'public.brizu_saude_da_fila_da_sofia()',
    'public.brizu_sofia_resposta_no_prazo(uuid, uuid, text)'
  ] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE')
       OR has_function_privilege('authenticated', f, 'EXECUTE')
       OR has_function_privilege('public', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'função % executável fora do servidor', f;
    END IF;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role sem EXECUTE em %', f;
    END IF;
  END LOOP;
  IF has_function_privilege('service_role', 'private.brizu_limpar_sofia()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_limpar_sofia()', 'EXECUTE')
     OR has_function_privilege('anon', 'private.brizu_limpar_sofia()', 'EXECUTE') THEN
    RAISE EXCEPTION 'a limpeza da Sofia não pode ser chamada de fora';
  END IF;
  IF has_table_privilege('service_role', 'private.brizu_retencao_sofia', 'SELECT')
     OR has_table_privilege('authenticated', 'private.brizu_retencao_sofia', 'SELECT')
     OR has_table_privilege('service_role', 'private.brizu_retencao_sofia', 'UPDATE') THEN
    RAISE EXCEPTION 'os prazos da limpeza não podem ser lidos nem mudados de fora';
  END IF;
  -- o que está ligado na entrega: só a fila (7 dias) e as confirmações (30)
  IF (SELECT array_agg(item || ':' || dias ORDER BY item) FROM private.brizu_retencao_sofia WHERE ligado)
     IS DISTINCT FROM ARRAY['confirmacoes:30', 'fila_payload:7'] THEN
    RAISE EXCEPTION 'itens ligados errados: %',
      (SELECT array_agg(item ORDER BY item) FROM private.brizu_retencao_sofia WHERE ligado);
  END IF;
  IF (SELECT count(*) FROM private.brizu_retencao_sofia) <> 14 THEN
    RAISE EXCEPTION 'a tabela de prazos não tem os 14 itens';
  END IF;
END $$;

-- dados da prova
CREATE TEMP TABLE prova (chave text PRIMARY KEY, id uuid) ON COMMIT DROP;
DO $$
DECLARE
  v_dono uuid := gen_random_uuid();
  v_loja uuid;
  v_conversa uuid;
  v_thread uuid;
BEGIN
  INSERT INTO auth.users (id, email) VALUES (v_dono, 'prova-r50-' || v_dono || '@teste.invalid');
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, ai_auto_reply_enabled)
  VALUES (v_dono, 'Prova R50', 'prova-r50-' || replace(v_dono::text, '-', ''),
          now() + interval '10 days', true)
  RETURNING id INTO v_loja;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name)
  VALUES (v_loja, '5523900000050', 'Prova R50') RETURNING id INTO v_conversa;
  INSERT INTO prova VALUES ('dono', v_dono), ('loja', v_loja), ('conversa', v_conversa);

  -- uma mensagem do cliente por caso; o id da mensagem fica em prova
  INSERT INTO prova
  SELECT k, gen_random_uuid()
    FROM unnest(ARRAY['velha_pendente', 'velha_retry', 'velha_vez_vencida', 'velha_vez_viva',
                      'recente', 'entregue_8d', 'morta_8d', 'entregue_6d']) k;

  INSERT INTO public.whatsapp_messages (id, conversation_id, shop_id, direction, body)
  SELECT p.id, v_conversa, v_loja, 'inbound', 'mensagem da prova ' || p.chave
    FROM prova p WHERE p.chave LIKE 'velha_%' OR p.chave IN ('recente', 'entregue_8d', 'morta_8d', 'entregue_6d');

  INSERT INTO public.sofia_dispatch_outbox
    (shop_id, conversation_id, message_id, idempotency_key, payload, status, attempts,
     next_attempt_at, lock_token, locked_at, dispatched_at, created_at, updated_at)
  SELECT v_loja, v_conversa, p.id, 'prova-r50-' || p.chave,
         jsonb_build_object('data', jsonb_build_object('pushName', 'Cliente', 'texto', 'oi')),
         CASE p.chave
           WHEN 'velha_retry' THEN 'retry'
           WHEN 'velha_vez_vencida' THEN 'processing'
           WHEN 'velha_vez_viva' THEN 'processing'
           WHEN 'entregue_8d' THEN 'succeeded'
           WHEN 'entregue_6d' THEN 'succeeded'
           WHEN 'morta_8d' THEN 'dead'
           ELSE 'pending' END,
         CASE WHEN p.chave IN ('velha_retry', 'velha_vez_vencida', 'velha_vez_viva') THEN 3 ELSE 0 END,
         CASE p.chave
           -- a próxima tentativa ainda no futuro: o prazo vence antes (quem para é a tentativa)
           WHEN 'velha_retry' THEN now() + interval '20 minutes'
           WHEN 'velha_pendente' THEN now() - interval '20 minutes'
           WHEN 'recente' THEN now() - interval '1 minute'
           ELSE NULL END,
         CASE WHEN p.chave LIKE 'velha_vez_%' THEN gen_random_uuid() END,
         CASE p.chave WHEN 'velha_vez_vencida' THEN now() - interval '6 minutes'
                      WHEN 'velha_vez_viva' THEN now() - interval '1 minute' END,
         CASE WHEN p.chave LIKE 'entregue_%' THEN now() - interval '9 days' END,
         CASE p.chave WHEN 'recente' THEN now() - interval '1 minute'
                      WHEN 'entregue_8d' THEN now() - interval '9 days'
                      WHEN 'morta_8d' THEN now() - interval '9 days'
                      WHEN 'entregue_6d' THEN now() - interval '6 days'
                      ELSE now() - interval '20 minutes' END,
         CASE p.chave WHEN 'entregue_8d' THEN now() - interval '8 days'
                      WHEN 'morta_8d' THEN now() - interval '8 days'
                      WHEN 'entregue_6d' THEN now() - interval '6 days'
                      ELSE now() - interval '1 minute' END
    FROM prova p
   WHERE p.chave LIKE 'velha_%' OR p.chave IN ('recente', 'entregue_8d', 'morta_8d', 'entregue_6d');

  -- conversa da equipe com a Sofia e as confirmações
  INSERT INTO public.sofia_threads (shop_id, user_id, created_at, updated_at)
  VALUES (v_loja, v_dono, now() - interval '400 days', now() - interval '400 days')
  RETURNING id INTO v_thread;
  INSERT INTO prova VALUES ('thread', v_thread);
  INSERT INTO private.sofia_confirmacoes_envio
    (nonce, shop_id, user_id, thread_id, destino, texto, conteudo_hash, criado_em, vence_em, consumido_em, desfecho)
  VALUES
    (gen_random_uuid(), v_loja, v_dono, v_thread, '5523900000050', 'usada velha', repeat('a', 64),
     now() - interval '40 days', now() - interval '40 days' + interval '10 minutes',
     now() - interval '31 days', 'confirmado'),
    (gen_random_uuid(), v_loja, v_dono, v_thread, '5523900000050', 'vencida velha', repeat('b', 64),
     now() - interval '40 days', now() - interval '31 days', NULL, NULL),
    (gen_random_uuid(), v_loja, v_dono, v_thread, '5523900000050', 'usada recente', repeat('c', 64),
     now() - interval '11 days', now() - interval '11 days' + interval '10 minutes',
     now() - interval '10 days', 'cancelado');
  INSERT INTO private.sofia_confirmacoes_acao
    (nonce, shop_id, user_id, thread_id, contexto, acao, pedido, pedido_hash, criado_em, vence_em)
  VALUES
    (gen_random_uuid(), v_loja, v_dono, v_thread, 'owner', 'agendar', '{}'::jsonb, repeat('d', 64),
     now() - interval '40 days', now() - interval '31 days'),
    (gen_random_uuid(), v_loja, v_dono, v_thread, 'owner', 'agendar', '{}'::jsonb, repeat('e', 64),
     now() - interval '2 minutes', now() + interval '8 minutes');
END $$;

-- 2. idade máxima no claim (como a rota: service_role)
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);

DO $$
DECLARE
  v_pegas uuid[];
  v_recente uuid := (SELECT id FROM prova WHERE chave = 'recente');
  r record;
BEGIN
  SELECT array_agg(c.message_id) INTO v_pegas FROM public.claim_sofia_dispatch_outbox(100) c
   WHERE c.conversation_id = (SELECT id FROM prova WHERE chave = 'conversa');
  IF v_pegas IS DISTINCT FROM ARRAY[v_recente] THEN
    RAISE EXCEPTION 'o claim devia pegar só a recebida há 1 minuto; pegou %', v_pegas;
  END IF;

  FOR r IN
    SELECT p.chave, o.status, o.last_error, o.lock_token
      FROM prova p JOIN public.sofia_dispatch_outbox o ON o.message_id = p.id
     WHERE p.chave LIKE 'velha_%'
  LOOP
    IF r.chave = 'velha_vez_viva' THEN
      IF r.status <> 'processing' OR r.lock_token IS NULL THEN
        RAISE EXCEPTION 'a idade tirou uma resposta que está sendo entregue agora (%)', r.status;
      END IF;
    ELSIF r.status <> 'dead' OR r.last_error IS DISTINCT FROM 'SOFIA_EXPIRADA_POR_IDADE' THEN
      RAISE EXCEPTION 'a % recebida há 20 min não morreu por idade: % / %', r.chave, r.status, r.last_error;
    END IF;
  END LOOP;

  -- a mensagem do cliente continua no Atendimento, com o texto
  IF (SELECT count(*) FROM public.whatsapp_messages m JOIN prova p ON p.id = m.id
       WHERE p.chave LIKE 'velha_%' AND m.body LIKE 'mensagem da prova %') <> 4 THEN
    RAISE EXCEPTION 'a mensagem do cliente sumiu do Atendimento';
  END IF;

  -- a entrega viva que falhar depois do prazo não volta: vira nova tentativa e
  -- o próximo claim a mata por idade
  PERFORM public.fail_sofia_dispatch_outbox(o.id, o.lock_token, 'SOFIA_DISPATCH_HTTP_503')
     FROM public.sofia_dispatch_outbox o JOIN prova p ON p.id = o.message_id
    WHERE p.chave = 'velha_vez_viva';
  PERFORM 1 FROM public.claim_sofia_dispatch_outbox(100);
  IF (SELECT o.status || '/' || o.last_error FROM public.sofia_dispatch_outbox o JOIN prova p ON p.id = o.message_id
       WHERE p.chave = 'velha_vez_viva') IS DISTINCT FROM 'dead/SOFIA_EXPIRADA_POR_IDADE' THEN
    RAISE EXCEPTION 'a tentativa depois do prazo não parou por idade';
  END IF;
END $$;

-- 2b. o prazo conferido na hora do envio: a recente foi pega no prazo e a vez
--     dela ainda vale; passados os 15 min, o envio é recusado e ela morre por
--     idade, mesmo com a vez viva (a regressão do claim antes do corte)
DO $$
DECLARE
  v_id uuid;
  v_vez uuid;
  r record;
BEGIN
  SELECT o.id, o.lock_token INTO v_id, v_vez
    FROM public.sofia_dispatch_outbox o JOIN prova p ON p.id = o.message_id
   WHERE p.chave = 'recente';
  IF v_vez IS NULL THEN
    RAISE EXCEPTION 'a recente devia estar com a vez do claim';
  END IF;
  IF public.brizu_sofia_resposta_no_prazo(v_id, v_vez) IS NOT TRUE THEN
    RAISE EXCEPTION 'recebida há 1 minuto, com a vez dela: devia poder enviar';
  END IF;
  -- a vez de outra tentativa não envia e não mexe na linha
  IF public.brizu_sofia_resposta_no_prazo(v_id, gen_random_uuid()) IS NOT FALSE THEN
    RAISE EXCEPTION 'uma vez que não é a desta tentativa pôde enviar';
  END IF;
  IF (SELECT status FROM public.sofia_dispatch_outbox WHERE id = v_id) <> 'processing' THEN
    RAISE EXCEPTION 'a conferência com a vez errada mexeu na linha';
  END IF;
  -- no prazo (recebida há 10 min), mas a vez venceu (pega há 6 min): um claim
  -- pode pegar a linha a qualquer momento, então não envia e não mexe nela
  UPDATE public.sofia_dispatch_outbox
     SET created_at = now() - interval '10 minutes', locked_at = now() - interval '6 minutes'
   WHERE id = v_id;
  IF public.brizu_sofia_resposta_no_prazo(v_id, v_vez) IS NOT FALSE THEN
    RAISE EXCEPTION 'com a vez vencida a conferência deixou enviar';
  END IF;
  SELECT status, lock_token INTO r FROM public.sofia_dispatch_outbox WHERE id = v_id;
  IF r.status <> 'processing' OR r.lock_token IS DISTINCT FROM v_vez THEN
    RAISE EXCEPTION 'a conferência com a vez vencida mexeu na linha: %', r.status;
  END IF;
  -- passaram os 15 min desde o recebimento, com a vez ainda viva (pega há 1 min)
  UPDATE public.sofia_dispatch_outbox
     SET created_at = now() - interval '16 minutes', locked_at = now() - interval '1 minute'
   WHERE id = v_id;
  -- outra ação depois de uma feita no prazo: passou do prazo, não age, e a
  -- linha NÃO morre (a confirmação da primeira ainda pode sair)
  IF public.brizu_sofia_resposta_no_prazo(v_id, v_vez, 'agir_apos_acao') IS NOT FALSE THEN
    RAISE EXCEPTION 'uma segunda ação pôde acontecer depois do prazo';
  END IF;
  IF (SELECT status FROM public.sofia_dispatch_outbox WHERE id = v_id) <> 'processing' THEN
    RAISE EXCEPTION 'a segunda ação recusada matou a linha (a confirmação da primeira se perderia)';
  END IF;
  -- modo desconhecido é recusado
  BEGIN
    PERFORM public.brizu_sofia_resposta_no_prazo(v_id, v_vez, 'qualquer');
    RAISE EXCEPTION 'modo desconhecido aceito';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  -- confirmando uma ação feita no prazo: a idade não barra e a linha não morre
  IF public.brizu_sofia_resposta_no_prazo(v_id, v_vez, 'confirmar') IS NOT TRUE THEN
    RAISE EXCEPTION 'a confirmação de uma ação feita no prazo foi barrada pela idade';
  END IF;
  IF (SELECT status FROM public.sofia_dispatch_outbox WHERE id = v_id) <> 'processing' THEN
    RAISE EXCEPTION 'a confirmação de uma ação matou a linha';
  END IF;
  -- mas a posse continua exigida: vez de outra tentativa ou vencida não confirma
  IF public.brizu_sofia_resposta_no_prazo(v_id, gen_random_uuid(), 'confirmar') IS NOT FALSE THEN
    RAISE EXCEPTION 'outra tentativa pôde confirmar a ação desta';
  END IF;
  UPDATE public.sofia_dispatch_outbox SET locked_at = now() - interval '6 minutes' WHERE id = v_id;
  IF public.brizu_sofia_resposta_no_prazo(v_id, v_vez, 'confirmar') IS NOT FALSE THEN
    RAISE EXCEPTION 'com a vez vencida a confirmação da ação pôde sair (outro claim mandaria de novo)';
  END IF;
  UPDATE public.sofia_dispatch_outbox SET locked_at = now() - interval '1 minute' WHERE id = v_id;
  IF public.brizu_sofia_resposta_no_prazo(v_id, v_vez) IS NOT FALSE THEN
    RAISE EXCEPTION 'passados os 15 min, o envio não foi recusado';
  END IF;
  SELECT status, last_error, lock_token, locked_at, next_attempt_at INTO r
    FROM public.sofia_dispatch_outbox WHERE id = v_id;
  IF r.status <> 'dead' OR r.last_error IS DISTINCT FROM 'SOFIA_EXPIRADA_POR_IDADE'
     OR r.lock_token IS NOT NULL OR r.locked_at IS NOT NULL OR r.next_attempt_at IS NOT NULL THEN
    RAISE EXCEPTION 'fora do prazo a linha devia morrer por idade com a vez limpa: % / %', r.status, r.last_error;
  END IF;
  -- o worker atrasado não consegue marcar como entregue nem pedir nova tentativa
  IF public.complete_sofia_dispatch_outbox(v_id, v_vez) IS NOT FALSE THEN
    RAISE EXCEPTION 'o worker atrasado marcou como entregue uma resposta morta por idade';
  END IF;
  -- e a mensagem do cliente continua no Atendimento
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_messages m JOIN prova p ON p.id = m.id
                  WHERE p.chave = 'recente') THEN
    RAISE EXCEPTION 'a mensagem do cliente sumiu';
  END IF;
  -- só o servidor (service_role) confere o prazo
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.brizu_sofia_resposta_no_prazo(v_id, v_vez);
    RAISE EXCEPTION 'a conferência do prazo respondeu ao papel authenticated';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
END $$;

-- 3. reentrega tardia da Evolution: a linha fica, sem resposta dupla, só o payload zerado
DO $$
DECLARE
  v_loja uuid := (SELECT id FROM prova WHERE chave = 'loja');
  v_conversa uuid := (SELECT id FROM prova WHERE chave = 'conversa');
  v_primeira record;
  v_reentrega record;
  v_res jsonb;
BEGIN
  SELECT * INTO v_primeira FROM public.persist_whatsapp_message_with_sofia_outbox(
    v_loja, v_conversa, 'inbound', 'quero marcar', NULL, NULL, 'EXT-R50-1', 'delivered',
    'evolution:prova:EXT-R50-1', '{"event":"messages.upsert","data":{"pushName":"Cliente","texto":"quero marcar"}}'::jsonb);
  IF NOT v_primeira.outbox_enqueued THEN
    RAISE EXCEPTION 'a primeira entrega não enfileirou';
  END IF;
  -- entregue há 8 dias
  UPDATE public.sofia_dispatch_outbox
     SET status = 'succeeded', dispatched_at = now() - interval '8 days',
         created_at = now() - interval '8 days', updated_at = now() - interval '8 days'
   WHERE id = v_primeira.outbox_id;

  v_res := private.brizu_limpar_sofia();
  IF (SELECT payload FROM public.sofia_dispatch_outbox WHERE id = v_primeira.outbox_id) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'o payload da resposta entregue há 8 dias não foi zerado';
  END IF;

  SELECT * INTO v_reentrega FROM public.persist_whatsapp_message_with_sofia_outbox(
    v_loja, v_conversa, 'inbound', 'quero marcar', NULL, NULL, 'EXT-R50-1', 'delivered',
    'evolution:prova:EXT-R50-1', '{"event":"messages.upsert","data":{"pushName":"Cliente","texto":"quero marcar"}}'::jsonb);
  IF v_reentrega.message_inserted OR v_reentrega.outbox_enqueued
     OR v_reentrega.outbox_id IS DISTINCT FROM v_primeira.outbox_id
     OR v_reentrega.message_id IS DISTINCT FROM v_primeira.message_id THEN
    RAISE EXCEPTION 'a reentrega tardia enfileirou de novo (resposta dupla): %', row_to_json(v_reentrega);
  END IF;
  IF (SELECT count(*) FROM public.sofia_dispatch_outbox
       WHERE shop_id = v_loja AND idempotency_key = 'evolution:prova:EXT-R50-1') <> 1
     OR (SELECT status || '/' || payload::text FROM public.sofia_dispatch_outbox
          WHERE id = v_primeira.outbox_id) IS DISTINCT FROM 'succeeded/{}' THEN
    RAISE EXCEPTION 'a reentrega mexeu na linha da fila';
  END IF;
  -- e o claim não pega a entregue
  IF EXISTS (SELECT 1 FROM public.claim_sofia_dispatch_outbox(100) c WHERE c.id = v_primeira.outbox_id) THEN
    RAISE EXCEPTION 'a resposta entregue voltou para a fila';
  END IF;
END $$;

SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.role', '', true);

-- 4. limpeza com os itens da entrega. Antes, a fila PARADA: duas pendentes que
-- nenhum claim viu (recebidas há 1 hora e há 8 dias).
DO $$
DECLARE
  v_loja uuid := (SELECT id FROM prova WHERE chave = 'loja');
  v_conversa uuid := (SELECT id FROM prova WHERE chave = 'conversa');
  k text;
  v_msg uuid;
  v_saude jsonb;
BEGIN
  FOREACH k IN ARRAY ARRAY['parada_1h', 'parada_8d'] LOOP
    INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    VALUES (v_conversa, v_loja, 'inbound', 'mensagem da prova ' || k) RETURNING id INTO v_msg;
    INSERT INTO prova VALUES (k, v_msg);
    INSERT INTO public.sofia_dispatch_outbox
      (shop_id, conversation_id, message_id, idempotency_key, payload, created_at, updated_at)
    VALUES (v_loja, v_conversa, v_msg, 'prova-r50-' || k, '{"data":{"texto":"oi"}}'::jsonb,
            now() - CASE k WHEN 'parada_1h' THEN interval '1 hour' ELSE interval '8 days' END,
            now() - CASE k WHEN 'parada_1h' THEN interval '1 hour' ELSE interval '8 days' END);
  END LOOP;
  -- o worker pegou e caiu: em processamento, lease vencido há 1 hora
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  VALUES (v_conversa, v_loja, 'inbound', 'mensagem da prova parada_travada') RETURNING id INTO v_msg;
  INSERT INTO prova VALUES ('parada_travada', v_msg);
  INSERT INTO public.sofia_dispatch_outbox
    (shop_id, conversation_id, message_id, idempotency_key, payload, status, attempts,
     locked_at, lock_token, created_at, updated_at)
  VALUES (v_loja, v_conversa, v_msg, 'prova-r50-parada_travada', '{"data":{"texto":"oi"}}'::jsonb,
          'processing', 1, now() - interval '1 hour', gen_random_uuid(),
          now() - interval '2 hours', now() - interval '1 hour');
  -- a saúde vê a fila parada
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_saude := public.brizu_saude_da_fila_da_sofia();
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  IF (v_saude->>'paradas_na_fila')::int <> 3 THEN
    RAISE EXCEPTION 'a saúde não contou as 3 paradas na fila (2 pendentes, 1 travada): %', v_saude;
  END IF;
END $$;

DO $$
DECLARE
  v_res jsonb;
  v_thread uuid := (SELECT id FROM prova WHERE chave = 'thread');
BEGIN
  v_res := private.brizu_limpar_sofia();
  -- sem claim nenhum, a limpeza mata as paradas por idade; a de 8 dias perde o payload
  IF (SELECT array_agg(p.chave || '=' || o.status || '/' || o.last_error || '/' || (o.payload = '{}'::jsonb)::text
                       ORDER BY p.chave)
        FROM prova p JOIN public.sofia_dispatch_outbox o ON o.message_id = p.id
       WHERE p.chave LIKE 'parada_%')
     IS DISTINCT FROM ARRAY['parada_1h=dead/SOFIA_EXPIRADA_POR_IDADE/false',
                            'parada_8d=dead/SOFIA_EXPIRADA_POR_IDADE/true',
                            'parada_travada=dead/SOFIA_EXPIRADA_POR_IDADE/false'] THEN
    RAISE EXCEPTION 'a limpeza não tratou a fila parada: %',
      (SELECT array_agg(p.chave || '=' || o.status || '/' || coalesce(o.last_error, '-'))
         FROM prova p JOIN public.sofia_dispatch_outbox o ON o.message_id = p.id
        WHERE p.chave LIKE 'parada_%');
  END IF;
  IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(v_res) k)
     IS DISTINCT FROM ARRAY['confirmacoes', 'fila_payload'] THEN
    RAISE EXCEPTION 'a limpeza rodou itens desligados: %', v_res;
  END IF;
  IF (SELECT array_agg(p.chave || '=' || (o.payload = '{}'::jsonb)::text ORDER BY p.chave)
        FROM prova p JOIN public.sofia_dispatch_outbox o ON o.message_id = p.id
       WHERE p.chave IN ('entregue_8d', 'morta_8d', 'entregue_6d', 'velha_pendente'))
     IS DISTINCT FROM ARRAY['entregue_6d=false', 'entregue_8d=true', 'morta_8d=true', 'velha_pendente=false'] THEN
    RAISE EXCEPTION 'payload zerado errado: %',
      (SELECT array_agg(p.chave || '=' || (o.payload = '{}'::jsonb)::text ORDER BY p.chave)
         FROM prova p JOIN public.sofia_dispatch_outbox o ON o.message_id = p.id);
  END IF;
  -- zerar o payload não mexe em updated_at (não há gatilho dele): a morta há 8
  -- dias não volta a contar como "expirada nas últimas 24 h"
  IF (SELECT o.updated_at FROM public.sofia_dispatch_outbox o JOIN prova p ON p.id = o.message_id
       WHERE p.chave = 'morta_8d') > now() - interval '7 days' THEN
    RAISE EXCEPTION 'zerar o payload mexeu em updated_at';
  END IF;
  -- a linha da entregue há 8 dias continua (idempotência)
  IF NOT EXISTS (SELECT 1 FROM public.sofia_dispatch_outbox o JOIN prova p ON p.id = o.message_id
                  WHERE p.chave = 'entregue_8d') THEN
    RAISE EXCEPTION 'a limpeza apagou a linha da fila';
  END IF;
  -- o payload da fila é só cópia operacional: zerado (conferido acima), o
  -- texto do cliente continua em whatsapp_messages, a tabela que o Atendimento
  -- lê (decisão do G0 do R50 para manter fila_payload ligado)
  IF (SELECT count(*) FROM public.whatsapp_messages m JOIN prova p ON p.id = m.id
       WHERE p.chave IN ('entregue_8d', 'morta_8d')
         AND m.body = 'mensagem da prova ' || p.chave) <> 2 THEN
    RAISE EXCEPTION 'zerar o payload tirou o texto do cliente de whatsapp_messages';
  END IF;
  IF (SELECT array_agg(texto ORDER BY texto) FROM private.sofia_confirmacoes_envio WHERE thread_id = v_thread)
     IS DISTINCT FROM ARRAY['usada recente'] THEN
    RAISE EXCEPTION 'confirmações de envio erradas depois da limpeza';
  END IF;
  IF (SELECT count(*) FROM private.sofia_confirmacoes_acao WHERE thread_id = v_thread) <> 1
     OR NOT EXISTS (SELECT 1 FROM private.sofia_confirmacoes_acao
                     WHERE thread_id = v_thread AND vence_em > now()) THEN
    RAISE EXCEPTION 'confirmações de ação erradas depois da limpeza';
  END IF;
  -- desligado não roda: a conversa da equipe de 400 dias fica
  IF NOT EXISTS (SELECT 1 FROM public.sofia_threads WHERE id = v_thread) THEN
    RAISE EXCEPTION 'a limpeza apagou a conversa da equipe com o item desligado';
  END IF;
END $$;

-- 6. rotina e saúde
DO $$
DECLARE v jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF public.brizu_agendar_limpeza_sofia() IS NOT TRUE THEN
      RAISE EXCEPTION 'não agendou';
    END IF;
    IF (SELECT count(*) FROM cron.job
         WHERE jobname = 'brizu-limpeza-sofia'
           AND active
           AND schedule = '30 3 * * *'
           AND command = 'SELECT private.brizu_limpar_sofia();') <> 1 THEN
      RAISE EXCEPTION 'rotina ausente, duplicada ou diferente';
    END IF;
    -- chamar de novo com a rotina certa não mexe: mesmo jobid, mesma data
    DECLARE
      v_job bigint := (SELECT jobid FROM cron.job WHERE jobname = 'brizu-limpeza-sofia');
      v_em timestamptz;
    BEGIN
      UPDATE private.brizu_limpeza_sofia_agenda SET agendada_em = now() - interval '3 days';
      v_em := now() - interval '3 days';
      IF public.brizu_agendar_limpeza_sofia() IS NOT TRUE
         OR (SELECT jobid FROM cron.job WHERE jobname = 'brizu-limpeza-sofia') IS DISTINCT FROM v_job
         OR (SELECT agendada_em FROM private.brizu_limpeza_sofia_agenda) IS DISTINCT FROM v_em THEN
        RAISE EXCEPTION 'reagendar a rotina certa trocou o jobid ou a data do agendamento';
      END IF;
      -- sem a linha da agenda, reagendar a rotina certa não inventa uma data
      DELETE FROM private.brizu_limpeza_sofia_agenda;
      IF public.brizu_agendar_limpeza_sofia() IS NOT TRUE
         OR EXISTS (SELECT 1 FROM private.brizu_limpeza_sofia_agenda) THEN
        RAISE EXCEPTION 'reagendar a rotina certa inventou a data do agendamento';
      END IF;
      INSERT INTO private.brizu_limpeza_sofia_agenda (agendada_em) VALUES (v_em);
    END;
  END IF;

  BEGIN
    PERFORM public.brizu_saude_da_fila_da_sofia();
    RAISE EXCEPTION 'a saúde respondeu sem service_role';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- agendar com o papel de um usuário logado é recusado mesmo com EXECUTE
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.brizu_agendar_limpeza_sofia();
    RAISE EXCEPTION 'agendar aceitou o papel authenticated';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);

  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v := public.brizu_saude_da_fila_da_sofia();
  -- 4 do claim + as 3 paradas que a limpeza matou
  IF (v->>'expiradas_por_idade_24h')::int < 7 OR (v->>'paradas_na_fila')::int <> 0 THEN
    RAISE EXCEPTION 'a saúde não contou as expiradas por idade: %', v;
  END IF;
  IF jsonb_array_length(v->'itens') <> 14 THEN
    RAISE EXCEPTION 'a saúde não trouxe os 14 itens: %', v;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND ((v->>'limpeza_agendada')::boolean IS NOT TRUE
          OR (v->>'limpeza_agendada_em')::timestamptz > now() - interval '2 days'
          OR v->>'limpeza_fuso' IS NULL) THEN
    RAISE EXCEPTION 'a saúde não viu a rotina agendada nem quando: %', v;
  END IF;
  -- a última execução TERMINADA vale; a que está rodando agora não conta
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    INSERT INTO cron.job_run_details (jobid, runid, job_pid, database, username, command, status,
                                      return_message, start_time, end_time)
    SELECT j.jobid, -901, 1, 'postgres', 'postgres', j.command, 'succeeded', '1 row',
           now() - interval '2 hours', now() - interval '2 hours' + interval '3 seconds'
      FROM cron.job j WHERE j.jobname = 'brizu-limpeza-sofia';
    INSERT INTO cron.job_run_details (jobid, runid, job_pid, database, username, command, status,
                                      return_message, start_time, end_time)
    SELECT j.jobid, -902, 2, 'postgres', 'postgres', j.command, 'running', NULL,
           now() - interval '1 minute', NULL
      FROM cron.job j WHERE j.jobname = 'brizu-limpeza-sofia';
    v := public.brizu_saude_da_fila_da_sofia();
    IF v->>'limpeza_ultimo_status' IS DISTINCT FROM 'succeeded'
       OR v->>'limpeza_ultima_execucao' IS NULL THEN
      RAISE EXCEPTION 'a saúde pegou a execução em andamento em vez da última terminada: %', v;
    END IF;
  END IF;
  -- desagendada, a saúde diz que não está (antes a página afirmava sempre)
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    -- pelo jobid: a rotina é do dono da função (postgres), não de quem roda a prova
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'brizu-limpeza-sofia';
    IF (public.brizu_saude_da_fila_da_sofia()->>'limpeza_agendada')::boolean THEN
      RAISE EXCEPTION 'a saúde afirma a rotina sem ela estar agendada';
    END IF;
  END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
END $$;

-- 5. cada item desligado roda sem erro quando ligado (por último: apaga dados)
DO $$
DECLARE v_res jsonb;
BEGIN
  UPDATE private.brizu_retencao_sofia SET ligado = true;
  v_res := private.brizu_limpar_sofia();
  IF (SELECT count(*) FROM jsonb_object_keys(v_res)) <> 14 THEN
    RAISE EXCEPTION 'nem todos os itens rodaram: %', v_res;
  END IF;
  -- a conversa da equipe de 400 dias, sem mensagem, sai com o item ligado
  IF EXISTS (SELECT 1 FROM public.sofia_threads WHERE id = (SELECT id FROM prova WHERE chave = 'thread')) THEN
    RAISE EXCEPTION 'threads_equipe ligado não apagou a conversa antiga';
  END IF;
END $$;

ROLLBACK;
