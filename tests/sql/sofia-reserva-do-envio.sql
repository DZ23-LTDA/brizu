-- Prova da migração 20261124002970 (R50, lote 2): reserva do envio por item da
-- fila da Sofia (a mesma resposta não sai duas vezes).
--   1. privilégios: reservar e liberar só pelo service_role; as funções dos
--      gatilhos e a conferência do registro não são chamadas de fora;
--   2. reserva: livre -> reservado; a mesma vez de novo -> reservado (sem mexer
--      na hora); outro id na mesma linha -> erro; vez vencida -> sem_vez;
--   3. a vez venceu no meio do envio e outro worker pegou a linha: reserva de
--      outra tentativa dentro da janela do servidor (480 s, a constante
--      JANELA_DO_ENVIO_EM_ANDAMENTO_S) -> em_andamento (nada sai, e a liberação
--      com a vez do outro worker não solta a reserva da primeira); passada a
--      janela e sem registro -> revisao: a linha morre como
--      SOFIA_ENVIO_A_REVISAR, o evento vai para integration_logs e a conversa
--      vai para a equipe com o aviso "Resposta a conferir";
--   4. a mensagem do id fixo gravada -> ja_enviado; liberar não solta reserva
--      de mensagem gravada;
--   5. liberar: só a reserva desta vez, sem registro;
--   6. todo caminho que mata a linha reservada sem registro vira revisão (o
--      gatilho BEFORE); reservada e gravada, o motivo fica;
--   7. idade: a linha reservada que morre por idade vira revisão; a confirmação
--      de uma ação feita, reservada e sem registro, ganha o aviso "conferir",
--      não "não chegou";
--   8. item antigo (reserva sem dono): cai quando o worker antigo devolve a
--      falha à fila; a reserva com dono não cai;
--   9. a saúde conta as revisões das últimas 24 h.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

-- 1. privilégios
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_sofia_reservar_envio(uuid, uuid, uuid, integer)',
    'public.brizu_sofia_liberar_envio(uuid, uuid)'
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
  FOREACH f IN ARRAY ARRAY[
    'private.brizu_sofia_envio_registrado(uuid, uuid, uuid)',
    'private.brizu_sofia_envio_a_revisar()',
    'private.brizu_sofia_reserva_sem_dono_cai()'
  ] LOOP
    IF has_function_privilege('service_role', f, 'EXECUTE')
       OR has_function_privilege('authenticated', f, 'EXECUTE')
       OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'função privada % chamável de fora', f;
    END IF;
  END LOOP;
END $$;

-- dados da prova
CREATE TEMP TABLE prova (chave text PRIMARY KEY, id uuid) ON COMMIT DROP;
DO $$
DECLARE
  v_dono uuid := gen_random_uuid();
  v_loja uuid;
  v_conversa uuid;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dono, 'prova-r50e-' || v_dono || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, ai_auto_reply_enabled)
  VALUES (ARRAY['barbearia'], v_dono, 'Prova R50 envio', 'prova-r50e-' || replace(v_dono::text, '-', ''),
          now() + interval '10 days', true)
  RETURNING id INTO v_loja;
  INSERT INTO prova VALUES ('dono', v_dono), ('loja', v_loja);
  -- uma conversa por caso (a revisão leva a conversa à equipe e o claim não a
  -- entrega mais à Sofia)
  INSERT INTO prova
  SELECT 'conv_' || k, gen_random_uuid()
    FROM unnest(ARRAY['vencida', 'gravada', 'liberar', 'gatilho', 'gatilho_gravada',
                      'idade', 'acao', 'antiga', 'com_dono']) k;
  INSERT INTO public.whatsapp_conversations (id, shop_id, phone, contact_name)
  SELECT p.id, v_loja, '55239000' || lpad((row_number() OVER ())::text, 5, '0'), 'Prova ' || p.chave
    FROM prova p WHERE p.chave LIKE 'conv_%';
  -- a mensagem do cliente e o id fixo da resposta de cada caso
  INSERT INTO prova
  SELECT 'msg_' || substr(p.chave, 6), gen_random_uuid() FROM prova p WHERE p.chave LIKE 'conv_%';
  INSERT INTO prova
  SELECT 'fixo_' || substr(p.chave, 6), gen_random_uuid() FROM prova p WHERE p.chave LIKE 'conv_%';
  INSERT INTO public.whatsapp_messages (id, conversation_id, shop_id, direction, body)
  SELECT m.id, c.id, v_loja, 'inbound', 'oi da prova ' || substr(c.chave, 6)
    FROM prova c JOIN prova m ON m.chave = 'msg_' || substr(c.chave, 6)
   WHERE c.chave LIKE 'conv_%';
  -- todas recebidas há 1 min, pendentes; os casos que precisam de outro
  -- estado mudam abaixo
  INSERT INTO public.sofia_dispatch_outbox
    (shop_id, conversation_id, message_id, idempotency_key, payload, status, created_at)
  SELECT v_loja, c.id, m.id, 'prova-r50e-' || substr(c.chave, 6),
         jsonb_build_object('data', jsonb_build_object('texto', 'oi')), 'pending',
         now() - interval '1 minute'
    FROM prova c JOIN prova m ON m.chave = 'msg_' || substr(c.chave, 6)
   WHERE c.chave LIKE 'conv_%';
  INSERT INTO prova
  SELECT 'item_' || substr(c.chave, 6), o.id
    FROM prova c JOIN public.sofia_dispatch_outbox o ON o.conversation_id = c.id
   WHERE c.chave LIKE 'conv_%';
END $$;

SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);

-- a reserva como o servidor a chama: com a janela da constante
-- JANELA_DO_ENVIO_EM_ANDAMENTO_S (src/lib/sofia/sofia-prazo.ts)
CREATE FUNCTION pg_temp.reservar(p_id uuid, p_vez uuid, p_msg uuid)
RETURNS text LANGUAGE sql AS
$$ SELECT public.brizu_sofia_reservar_envio(p_id, p_vez, p_msg, 480) $$;

-- os casos que a prova conduz pelo claim: todos pegos agora
CREATE TEMP TABLE vez (chave text PRIMARY KEY, token uuid) ON COMMIT DROP;
INSERT INTO vez
SELECT substr(p.chave, 6), c.lock_token
  FROM public.claim_sofia_dispatch_outbox(100) c
  JOIN prova p ON p.id = c.id AND p.chave LIKE 'item_%';

DO $$
DECLARE
  v_conta int;
BEGIN
  SELECT count(*) INTO v_conta FROM vez;
  IF v_conta <> 9 THEN
    RAISE EXCEPTION 'o claim devia pegar os 9 casos, pegou %', v_conta;
  END IF;
END $$;

-- 2 e 3. reserva, a vez vencida e o outro worker
DO $$
DECLARE
  v_item uuid := (SELECT id FROM prova WHERE chave = 'item_vencida');
  v_fixo uuid := (SELECT id FROM prova WHERE chave = 'fixo_vencida');
  v_a uuid := (SELECT token FROM vez WHERE chave = 'vencida');
  v_b uuid;
  v_r text;
  v_desde timestamptz;
  v_antes bigint;
  v_aviso text;
  v_equipe boolean;
BEGIN
  v_r := pg_temp.reservar(v_item, v_a, v_fixo);
  IF v_r <> 'reservado' THEN RAISE EXCEPTION 'livre devia reservar, veio %', v_r; END IF;
  SELECT enviando_desde INTO v_desde FROM public.sofia_dispatch_outbox WHERE id = v_item;
  PERFORM pg_sleep(0.01);
  v_r := pg_temp.reservar(v_item, v_a, v_fixo);
  IF v_r <> 'reservado' THEN RAISE EXCEPTION 'a mesma vez devia seguir reservada, veio %', v_r; END IF;
  IF (SELECT enviando_desde FROM public.sofia_dispatch_outbox WHERE id = v_item) IS DISTINCT FROM v_desde THEN
    RAISE EXCEPTION 'a segunda reserva da mesma vez mudou a hora da reserva';
  END IF;
  BEGIN
    PERFORM pg_temp.reservar(v_item, v_a, gen_random_uuid());
    RAISE EXCEPTION 'outro id na mesma linha devia falhar';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  -- a vez de A vence no meio do envio (6 min)
  UPDATE public.sofia_dispatch_outbox SET locked_at = now() - interval '6 minutes' WHERE id = v_item;
  v_r := pg_temp.reservar(v_item, v_a, v_fixo);
  IF v_r <> 'sem_vez' THEN RAISE EXCEPTION 'a vez vencida devia dar sem_vez, veio %', v_r; END IF;
  -- outro worker pega a linha (a vez vencida volta ao claim)
  SELECT c.lock_token INTO v_b FROM public.claim_sofia_dispatch_outbox(100) c WHERE c.id = v_item;
  IF v_b IS NULL OR v_b = v_a THEN RAISE EXCEPTION 'o claim devia dar outra vez à linha'; END IF;
  -- a reserva de A é de agora há pouco: o envio dela pode estar no ar
  v_r := pg_temp.reservar(v_item, v_b, v_fixo);
  IF v_r <> 'em_andamento' THEN RAISE EXCEPTION 'reserva recente de outra vez devia dar em_andamento, veio %', v_r; END IF;
  IF (SELECT status FROM public.sofia_dispatch_outbox WHERE id = v_item) <> 'processing' THEN
    RAISE EXCEPTION 'em_andamento não pode matar a linha';
  END IF;
  -- R50 lote 4b: B, que viu em_andamento, não derruba a reserva de A: a
  -- liberação com a vez de B não acha nada (a reserva é da vez de A), e a
  -- reserva, a hora e o id seguem os de A (o servidor nem chama a liberação
  -- nem devolve a falha nesse caso; esta é a segunda trava)
  IF public.brizu_sofia_liberar_envio(v_item, v_b) THEN
    RAISE EXCEPTION 'a liberação de B soltou a reserva de A';
  END IF;
  IF (SELECT envio_token IS DISTINCT FROM v_a OR enviando_desde IS DISTINCT FROM v_desde
             OR envio_mensagem_id IS DISTINCT FROM v_fixo
        FROM public.sofia_dispatch_outbox WHERE id = v_item) THEN
    RAISE EXCEPTION 'a reserva de A mudou depois do em_andamento de B';
  END IF;
  -- 7 min depois ainda conta como no ar (a janela é de 8 min: a vez de 5 min
  -- mais o pior POST, que pode começar no fim da vez)
  UPDATE public.sofia_dispatch_outbox SET enviando_desde = now() - interval '7 minutes' WHERE id = v_item;
  v_r := pg_temp.reservar(v_item, v_b, v_fixo);
  IF v_r <> 'em_andamento' THEN RAISE EXCEPTION 'dentro da janela devia seguir em_andamento, veio %', v_r; END IF;
  -- a janela fora dos limites é erro do chamador
  BEGIN
    PERFORM public.brizu_sofia_reservar_envio(v_item, v_b, v_fixo, 30);
    RAISE EXCEPTION 'janela de 30 s devia falhar';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_sofia_reservar_envio(v_item, v_b, v_fixo, NULL);
    RAISE EXCEPTION 'janela nula devia falhar';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  -- passada a janela (9 min), sem registro: revisão, não reenvio
  UPDATE public.sofia_dispatch_outbox SET enviando_desde = now() - interval '9 minutes' WHERE id = v_item;
  SELECT count(*) INTO v_antes FROM public.integration_logs
   WHERE provider = 'sofia' AND event = 'envio_a_revisar';
  v_r := pg_temp.reservar(v_item, v_b, v_fixo);
  IF v_r <> 'revisao' THEN RAISE EXCEPTION 'reserva velha sem registro devia ir para revisão, veio %', v_r; END IF;
  IF (SELECT status || '|' || last_error FROM public.sofia_dispatch_outbox WHERE id = v_item)
     <> 'dead|SOFIA_ENVIO_A_REVISAR' THEN
    RAISE EXCEPTION 'a linha da revisão devia morrer como SOFIA_ENVIO_A_REVISAR, ficou %',
      (SELECT status || '|' || last_error FROM public.sofia_dispatch_outbox WHERE id = v_item);
  END IF;
  IF (SELECT count(*) FROM public.integration_logs
       WHERE provider = 'sofia' AND event = 'envio_a_revisar') <> v_antes + 1 THEN
    RAISE EXCEPTION 'a revisão devia gravar um evento envio_a_revisar';
  END IF;
  SELECT c.aviso_para_equipe, c.human_requested INTO v_aviso, v_equipe
    FROM public.whatsapp_conversations c
   WHERE c.id = (SELECT id FROM prova WHERE chave = 'conv_vencida');
  IF NOT coalesce(v_equipe, false) OR v_aviso NOT LIKE 'Resposta a conferir:%' THEN
    RAISE EXCEPTION 'a conversa da revisão devia ir à equipe com "Resposta a conferir", veio % / %', v_equipe, v_aviso;
  END IF;
  -- ir para a equipe não manda nada ao cliente: nenhuma mensagem de saída nem
  -- item na fila de entrega do WhatsApp para esta conversa
  IF EXISTS (SELECT 1 FROM public.whatsapp_messages m
              WHERE m.conversation_id = (SELECT id FROM prova WHERE chave = 'conv_vencida')
                AND m.direction = 'outbound')
     OR EXISTS (SELECT 1 FROM public.whatsapp_delivery_outbox d
                 WHERE d.conversation_id = (SELECT id FROM prova WHERE chave = 'conv_vencida')) THEN
    RAISE EXCEPTION 'a revisão não pode mandar mensagem automática ao cliente';
  END IF;
  -- depois de morta, a reserva não volta a valer para ninguém
  v_r := pg_temp.reservar(v_item, v_b, v_fixo);
  IF v_r <> 'sem_vez' THEN RAISE EXCEPTION 'linha morta devia dar sem_vez, veio %', v_r; END IF;
END $$;

-- 4. a mensagem do id fixo gravada
DO $$
DECLARE
  v_item uuid := (SELECT id FROM prova WHERE chave = 'item_gravada');
  v_fixo uuid := (SELECT id FROM prova WHERE chave = 'fixo_gravada');
  v_a uuid := (SELECT token FROM vez WHERE chave = 'gravada');
  v_r text;
BEGIN
  v_r := pg_temp.reservar(v_item, v_a, v_fixo);
  IF v_r <> 'reservado' THEN RAISE EXCEPTION 'devia reservar, veio %', v_r; END IF;
  INSERT INTO public.whatsapp_messages (id, conversation_id, shop_id, direction, body, status)
  VALUES (v_fixo, (SELECT id FROM prova WHERE chave = 'conv_gravada'),
          (SELECT id FROM prova WHERE chave = 'loja'), 'outbound', 'resposta da prova', 'sent');
  v_r := pg_temp.reservar(v_item, v_a, v_fixo);
  IF v_r <> 'ja_enviado' THEN RAISE EXCEPTION 'a mensagem gravada devia dar ja_enviado, veio %', v_r; END IF;
  IF public.brizu_sofia_liberar_envio(v_item, v_a) THEN
    RAISE EXCEPTION 'liberar não pode soltar a reserva de uma mensagem gravada';
  END IF;
  -- outra vez (o worker caiu depois de gravar): também ja_enviado, mesmo com a
  -- reserva velha
  UPDATE public.sofia_dispatch_outbox
     SET locked_at = now() - interval '6 minutes', enviando_desde = now() - interval '10 minutes'
   WHERE id = v_item;
  v_a := (SELECT c.lock_token FROM public.claim_sofia_dispatch_outbox(100) c WHERE c.id = v_item);
  v_r := pg_temp.reservar(v_item, v_a, v_fixo);
  IF v_r <> 'ja_enviado' THEN RAISE EXCEPTION 'gravada com reserva velha devia dar ja_enviado, veio %', v_r; END IF;
  -- a mesma mensagem com id fixo numa conversa de outro caso não conta
  IF private.brizu_sofia_envio_registrado((SELECT id FROM prova WHERE chave = 'conv_liberar'),
                                          (SELECT id FROM prova WHERE chave = 'loja'), v_fixo) THEN
    RAISE EXCEPTION 'o registro de outra conversa não pode contar';
  END IF;
END $$;

-- 5. liberar
DO $$
DECLARE
  v_item uuid := (SELECT id FROM prova WHERE chave = 'item_liberar');
  v_fixo uuid := (SELECT id FROM prova WHERE chave = 'fixo_liberar');
  v_a uuid := (SELECT token FROM vez WHERE chave = 'liberar');
  v_r text;
BEGIN
  IF public.brizu_sofia_liberar_envio(v_item, v_a) THEN
    RAISE EXCEPTION 'sem reserva, liberar não tem o que soltar';
  END IF;
  v_r := pg_temp.reservar(v_item, v_a, v_fixo);
  IF public.brizu_sofia_liberar_envio(v_item, gen_random_uuid()) THEN
    RAISE EXCEPTION 'outra vez não pode soltar a reserva';
  END IF;
  IF NOT public.brizu_sofia_liberar_envio(v_item, v_a) THEN
    RAISE EXCEPTION 'a própria vez devia soltar a reserva sem registro';
  END IF;
  IF (SELECT enviando_desde IS NOT NULL OR envio_token IS NOT NULL OR envio_mensagem_id IS NOT NULL
        FROM public.sofia_dispatch_outbox WHERE id = v_item) THEN
    RAISE EXCEPTION 'liberar devia limpar a reserva inteira';
  END IF;
  -- solta, a nova tentativa reserva de novo
  v_r := pg_temp.reservar(v_item, v_a, v_fixo);
  IF v_r <> 'reservado' THEN RAISE EXCEPTION 'depois de soltar devia reservar, veio %', v_r; END IF;
END $$;

-- 6. qualquer caminho que mata a linha reservada sem registro vira revisão
DO $$
DECLARE
  v_item uuid := (SELECT id FROM prova WHERE chave = 'item_gatilho');
  v_item2 uuid := (SELECT id FROM prova WHERE chave = 'item_gatilho_gravada');
  v_fixo2 uuid := (SELECT id FROM prova WHERE chave = 'fixo_gatilho_gravada');
  v_st text;
BEGIN
  PERFORM pg_temp.reservar(v_item, (SELECT token FROM vez WHERE chave = 'gatilho'),
                                            (SELECT id FROM prova WHERE chave = 'fixo_gatilho'));
  -- o teto de tentativas pelo fail
  UPDATE public.sofia_dispatch_outbox SET attempts = max_attempts WHERE id = v_item;
  SELECT f.status INTO v_st
    FROM public.fail_sofia_dispatch_outbox(v_item, (SELECT token FROM vez WHERE chave = 'gatilho'), 'send_error') f;
  IF (SELECT status || '|' || last_error FROM public.sofia_dispatch_outbox WHERE id = v_item)
     <> 'dead|SOFIA_ENVIO_A_REVISAR' THEN
    RAISE EXCEPTION 'reservada e morta pelo teto devia virar revisão, ficou % (fail: %)',
      (SELECT status || '|' || coalesce(last_error, '') FROM public.sofia_dispatch_outbox WHERE id = v_item), v_st;
  END IF;
  -- reservada e gravada: morre com o motivo que tiver, sem revisão
  PERFORM pg_temp.reservar(v_item2, (SELECT token FROM vez WHERE chave = 'gatilho_gravada'), v_fixo2);
  INSERT INTO public.whatsapp_messages (id, conversation_id, shop_id, direction, body, status)
  VALUES (v_fixo2, (SELECT id FROM prova WHERE chave = 'conv_gatilho_gravada'),
          (SELECT id FROM prova WHERE chave = 'loja'), 'outbound', 'resposta gravada', 'sent');
  UPDATE public.sofia_dispatch_outbox
     SET status = 'dead', last_error = 'SOFIA_SKIPPED_SHOP_DISABLED', lock_token = NULL, locked_at = NULL
   WHERE id = v_item2;
  IF (SELECT last_error FROM public.sofia_dispatch_outbox WHERE id = v_item2) <> 'SOFIA_SKIPPED_SHOP_DISABLED' THEN
    RAISE EXCEPTION 'reservada e gravada não é revisão';
  END IF;
  IF (SELECT human_requested FROM public.whatsapp_conversations
       WHERE id = (SELECT id FROM prova WHERE chave = 'conv_gatilho_gravada')) THEN
    RAISE EXCEPTION 'reservada e gravada (sem ação) não vai à equipe';
  END IF;
END $$;

-- 7. idade e a confirmação de uma ação feita
DO $$
DECLARE
  v_item uuid := (SELECT id FROM prova WHERE chave = 'item_idade');
  v_acao uuid := (SELECT id FROM prova WHERE chave = 'item_acao');
  v_aviso text;
BEGIN
  PERFORM pg_temp.reservar(v_item, (SELECT token FROM vez WHERE chave = 'idade'),
                                            (SELECT id FROM prova WHERE chave = 'fixo_idade'));
  -- recebida há 20 min, a vez vencida: o claim mata por idade... e vira revisão
  UPDATE public.sofia_dispatch_outbox
     SET created_at = now() - interval '20 minutes', locked_at = now() - interval '6 minutes'
   WHERE id = v_item;
  PERFORM 1 FROM public.claim_sofia_dispatch_outbox(100);
  IF (SELECT status || '|' || last_error FROM public.sofia_dispatch_outbox WHERE id = v_item)
     <> 'dead|SOFIA_ENVIO_A_REVISAR' THEN
    RAISE EXCEPTION 'reservada e morta por idade devia virar revisão, ficou %',
      (SELECT status || '|' || coalesce(last_error, '') FROM public.sofia_dispatch_outbox WHERE id = v_item);
  END IF;
  IF NOT (SELECT human_requested FROM public.whatsapp_conversations
           WHERE id = (SELECT id FROM prova WHERE chave = 'conv_idade')) THEN
    RAISE EXCEPTION 'a revisão por idade devia levar a conversa à equipe';
  END IF;
  -- a confirmação de uma ação feita, reservada, sem texto guardado: para a
  -- equipe, com o aviso de conferir (pode ter saído)
  PERFORM public.brizu_sofia_registrar_acao(v_acao, (SELECT token FROM vez WHERE chave = 'acao'), NULL);
  PERFORM pg_temp.reservar(v_acao, (SELECT token FROM vez WHERE chave = 'acao'),
                                            (SELECT id FROM prova WHERE chave = 'fixo_acao'));
  IF NOT public.brizu_sofia_confirmacao_para_equipe(v_acao, (SELECT token FROM vez WHERE chave = 'acao')) THEN
    RAISE EXCEPTION 'a ida à equipe devia valer com a vez viva';
  END IF;
  SELECT aviso_para_equipe INTO v_aviso FROM public.whatsapp_conversations
   WHERE id = (SELECT id FROM prova WHERE chave = 'conv_acao');
  IF (SELECT last_error FROM public.sofia_dispatch_outbox WHERE id = v_acao) <> 'SOFIA_ENVIO_A_REVISAR'
     OR v_aviso NOT LIKE 'Resposta a conferir:%' THEN
    RAISE EXCEPTION 'a confirmação reservada sem registro devia ser revisão com "Resposta a conferir", veio % / %',
      (SELECT last_error FROM public.sofia_dispatch_outbox WHERE id = v_acao), v_aviso;
  END IF;
END $$;

-- 8. item antigo: a reserva sem dono cai na volta à fila; a com dono não
DO $$
DECLARE
  v_antiga uuid := (SELECT id FROM prova WHERE chave = 'item_antiga');
  v_dono uuid := (SELECT id FROM prova WHERE chave = 'item_com_dono');
  v_r text;
BEGIN
  -- como a migração deixa a linha em processamento na hora dela
  UPDATE public.sofia_dispatch_outbox SET enviando_desde = locked_at, envio_token = NULL
   WHERE id = v_antiga;
  -- o worker antigo (sem reserva) ainda tem a vez e chama a reserva? Não: ele
  -- nem a conhece. Uma tentativa nova com a vez desta linha vê a reserva sem
  -- dono como de outra tentativa (recente: em_andamento)
  v_r := pg_temp.reservar(v_antiga, (SELECT token FROM vez WHERE chave = 'antiga'),
                                           (SELECT id FROM prova WHERE chave = 'fixo_antiga'));
  IF v_r <> 'em_andamento' THEN RAISE EXCEPTION 'reserva sem dono recente devia dar em_andamento, veio %', v_r; END IF;
  -- o worker antigo devolve a falha à fila (o envio não saiu): a reserva cai
  PERFORM public.fail_sofia_dispatch_outbox(v_antiga, (SELECT token FROM vez WHERE chave = 'antiga'), 'send_error');
  IF (SELECT status FROM public.sofia_dispatch_outbox WHERE id = v_antiga) <> 'retry'
     OR (SELECT enviando_desde FROM public.sofia_dispatch_outbox WHERE id = v_antiga) IS NOT NULL THEN
    RAISE EXCEPTION 'a reserva sem dono devia cair na volta à fila';
  END IF;
  -- a reserva com dono (exceção depois de reservar) NÃO cai na volta à fila
  PERFORM pg_temp.reservar(v_dono, (SELECT token FROM vez WHERE chave = 'com_dono'),
                                            (SELECT id FROM prova WHERE chave = 'fixo_com_dono'));
  PERFORM public.fail_sofia_dispatch_outbox(v_dono, (SELECT token FROM vez WHERE chave = 'com_dono'), 'caiu');
  IF (SELECT enviando_desde FROM public.sofia_dispatch_outbox WHERE id = v_dono) IS NULL THEN
    RAISE EXCEPTION 'a reserva com dono não pode cair na volta à fila (a próxima tentativa vai para revisão)';
  END IF;
END $$;

-- 9. a saúde conta as revisões (4 nesta prova: vencida, gatilho, idade e acao)
DO $$
DECLARE
  v_saude jsonb := public.brizu_saude_da_fila_da_sofia();
BEGIN
  IF NOT (v_saude ? 'envios_a_revisar_24h') THEN
    RAISE EXCEPTION 'a saúde não tem envios_a_revisar_24h';
  END IF;
  IF (v_saude->>'envios_a_revisar_24h')::int <
     (SELECT count(*) FROM public.integration_logs l
       WHERE l.provider = 'sofia' AND l.event = 'envio_a_revisar'
         AND l.payload->>'item_id' IN (SELECT id::text FROM prova WHERE chave LIKE 'item_%'))
     OR (SELECT count(*) FROM public.integration_logs l
          WHERE l.provider = 'sofia' AND l.event = 'envio_a_revisar'
            AND l.payload->>'item_id' IN (SELECT id::text FROM prova WHERE chave LIKE 'item_%')) <> 4 THEN
    RAISE EXCEPTION 'a saúde devia contar as 4 revisões desta prova, veio %', v_saude->>'envios_a_revisar_24h';
  END IF;
END $$;

ROLLBACK;
