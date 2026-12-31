-- 20261124003645: a regra que o estabelecimento cria responde à mensagem recebida, uma vez, pela fila que já existe, e fica calada quando
-- a conversa não é do atendimento automático. Roda numa transação e desfaz tudo.
BEGIN;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids(nome) VALUES ('dona'), ('loja'), ('vencida'), ('conv'), ('conv_vencida'), ('ficha');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_veio text, _devia text, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _devia THEN RAISE EXCEPTION 'FALHOU: %: veio %, devia %', _msg, coalesce(_veio, 'nulo'), coalesce(_devia, 'nulo'); END IF;
END $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users(id, instance_id, aud, role, email, created_at, updated_at)
VALUES (pg_temp.id('dona'), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'prova-3645@teste.invalid', now(), now());
INSERT INTO public.shops(ramos, id, owner_id, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone, business_type, created_at)
SELECT ARRAY['barbearia'], pg_temp.id(n), pg_temp.id('dona'), n, 'prova-3645-' || n, 'pro', 'active', now() - interval '60 days', ate,
       'America/Sao_Paulo', 'barbearia', now() - interval '60 days'
  FROM (VALUES ('loja', now() + interval '20 days'), ('vencida', now() - interval '20 days')) AS v(n, ate);
INSERT INTO public.whatsapp_conversations(id, shop_id, phone)
VALUES (pg_temp.id('conv'), pg_temp.id('loja'), '5561990003645'), (pg_temp.id('conv_vencida'), pg_temp.id('vencida'), '5561990003645');
INSERT INTO public.clients(id, shop_id, name, phone) VALUES (pg_temp.id('ficha'), pg_temp.id('loja'), 'Prova', '61990003645');
SET LOCAL session_replication_role = origin;

-- 1) o que casa
SELECT pg_temp.igual(private.brizu_regra_casa(texto, palavras, tipo)::text, devia::text, format('%s %s %s', tipo, palavras, texto))
  FROM (VALUES
    ('Oi, tudo bem?', ARRAY['oi'], 'contains', true),
    ('volto depois', ARRAY['oi'], 'contains', false),
    ('qual o ENDEREÇO?', ARRAY['endereco'], 'contains', true),
    ('qual o endereco', ARRAY['Endereço'], 'contains', true),
    ('aceita cartão de crédito?', ARRAY['cartao de credito'], 'contains', true),
    ('100% de desconto', ARRAY['%'], 'contains', false),
    ('Olá!!', ARRAY['ola'], 'exact', true),
    ('ola pessoal', ARRAY['ola'], 'exact', false),
    ('ola pessoal', ARRAY['ola'], 'starts_with', true),
    ('ah, ola', ARRAY['ola'], 'starts_with', false),
    ('qualquer coisa', ARRAY[]::text[], 'contains', false),
    ('qualquer coisa', ARRAY['', ' '], 'contains', false)) AS c(texto, palavras, tipo, devia);

INSERT INTO public.whatsapp_auto_replies(shop_id, name, trigger_keywords, match_type, response_body, priority, active)
SELECT pg_temp.id(l), n, k, 'contains', r, p, a
  FROM (VALUES ('loja', 'saudação', ARRAY['oi'], ' Olá! ', 1, true), ('loja', 'endereço', ARRAY['endereço'], 'Rua 1', 5, true),
               ('loja', 'desligada', ARRAY['preço'], 'nunca', 9, false), ('loja', 'grande', ARRAY['horario'], repeat('a', 4001), 9, true),
               ('vencida', 'saudação', ARRAY['oi'], 'Olá!', 1, true)) AS v(l, n, k, r, p, a);

-- a entrada da Evolution: quem ficou com a mensagem (regra, sofia ou ninguém), quantos envios saíram e o texto
CREATE FUNCTION pg_temp.recebe(_ext text, _texto text, _conv text DEFAULT 'conv', _midia text DEFAULT NULL, _sofia boolean DEFAULT true) RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE r record; v_loja uuid := pg_temp.id(CASE _conv WHEN 'conv' THEN 'loja' ELSE 'vencida' END); v text;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  SELECT * INTO r FROM public.persist_whatsapp_message_with_sofia_outbox(v_loja, pg_temp.id(_conv), 'inbound', _texto, _midia, NULL, _ext, 'delivered',
    CASE WHEN _sofia THEN 'k:' || _ext END, CASE WHEN _sofia THEN jsonb_build_object('event', 'messages.upsert') END);
  RESET ROLE;
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.sofia_dispatch_outbox s WHERE s.message_id = r.message_id) THEN 'sofia' ELSE '' END
         || coalesce((SELECT 'regra:' || count(*) || ':' || min(o.payload ->> 'text') FROM public.outbox_events o
                       WHERE o.aggregate_id = private.brizu_id_da_resposta_automatica(r.message_id) HAVING count(*) > 0), '') INTO v;
  RETURN coalesce(nullif(v, ''), 'ninguém');
END $f$;
GRANT SELECT ON ids TO service_role;
CREATE FUNCTION pg_temp.passa_uma_hora() RETURNS void LANGUAGE sql AS $f$
  UPDATE public.rate_limit_buckets SET window_start = window_start - interval '2 hours', expira_em = expira_em - interval '2 hours' WHERE key LIKE 'wa:regra:%' $f$;

DO $$
DECLARE v_id uuid; v_conv uuid := pg_temp.id('conv'); v_loja uuid := pg_temp.id('loja'); r record;
BEGIN
  -- 2) casa: responde uma vez, no lugar da Sofia, com o texto da regra e depois da mensagem do cliente
  PERFORM pg_temp.igual(pg_temp.recebe('e1', 'Oi!'), 'regra:1:Olá!', 'a regra responde');
  PERFORM pg_temp.igual(pg_temp.recebe('e1', 'Oi!'), 'regra:1:Olá!', 'reentrega não repete nem chama a Sofia');
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.sofia_dispatch_outbox s JOIN public.whatsapp_messages m ON m.id = s.message_id
    WHERE m.external_id = 'e1' AND m.shop_id = v_loja), '0', 'a regra respondeu: a fila da Sofia não recebeu a mensagem');
  SELECT m.* INTO r FROM public.whatsapp_messages m WHERE m.conversation_id = v_conv AND m.direction = 'outbound';
  v_id := r.id;
  PERFORM pg_temp.igual(r.status || ':' || r.body || ':' || (r.sent_by IS NULL)
    || ':' || (r.created_at > (SELECT i.created_at FROM public.whatsapp_messages i WHERE i.external_id = 'e1' AND i.shop_id = v_loja)),
    'queued:Olá!:true:true', 'a resposta na conversa');

  -- 3) a mesma regra não repete em uma hora: a mensagem segue para a Sofia; outra regra ainda fala; passada a hora, volta
  PERFORM pg_temp.igual(pg_temp.recebe('e2', 'oi de novo'), 'sofia', 'segunda vez em uma hora');
  PERFORM pg_temp.igual((SELECT count::text FROM public.rate_limit_buckets WHERE key = 'wa:regra:loja:' || v_loja), '1', 'o teto da loja conta só o que saiu');
  PERFORM pg_temp.igual(pg_temp.recebe('e3', 'oi, qual o endereço'), 'regra:1:Rua 1', 'outra regra, a de maior prioridade');
  PERFORM pg_temp.passa_uma_hora();
  PERFORM pg_temp.igual(pg_temp.recebe('e4', 'oi'), 'regra:1:Olá!', 'passada a hora');
  PERFORM pg_temp.passa_uma_hora();

  -- 4) sem regra, regra desligada, grande demais, ou mídia: o caminho de antes
  PERFORM pg_temp.igual(pg_temp.recebe('s1', 'quero marcar'), 'sofia', 'nenhuma regra');
  PERFORM pg_temp.igual(pg_temp.recebe('s2', 'qual o preço'), 'sofia', 'regra desligada');
  PERFORM pg_temp.igual(pg_temp.recebe('s3', 'qual o horario'), 'sofia', 'resposta acima do limite');
  PERFORM pg_temp.igual(pg_temp.recebe('s4', '🎙️ oi', 'conv', 'audio'), 'sofia', 'áudio');
  PERFORM pg_temp.igual(pg_temp.recebe('s5', 'oi', 'conv', NULL, false), 'ninguém', 'o servidor não pediu resposta (SAIR, atendente, bloqueio)');

  -- resposta com link do horário: a mensagem guarda o código escondido e a fila o texto inteiro, como o envio confere (comCodigoEscondido)
  INSERT INTO public.whatsapp_auto_replies(shop_id, name, trigger_keywords, match_type, response_body, priority, active)
  VALUES (v_loja, 'link', ARRAY['link'], 'contains', 'Veja https://x.test/horario#t=abc_D-1 aqui', 1, true);
  PERFORM pg_temp.igual(pg_temp.recebe('l1', 'me manda o link'), 'regra:1:Veja https://x.test/horario#t=abc_D-1 aqui', 'o texto inteiro vai na fila');
  PERFORM pg_temp.igual((SELECT o.body FROM public.whatsapp_messages i JOIN public.whatsapp_messages o ON o.id = private.brizu_id_da_resposta_automatica(i.id)
    WHERE i.external_id = 'l1' AND i.shop_id = v_loja), 'Veja https://x.test/horario#t=… aqui', 'e a mensagem guardada esconde o código');

  -- 5) a conversa não é do automático
  UPDATE public.whatsapp_conversations SET assigned_to = pg_temp.id('dona'), pipeline_status = 'human_active' WHERE id = v_conv;
  PERFORM pg_temp.igual(pg_temp.recebe('h1', 'oi'), 'sofia', 'a equipe assumiu');
  UPDATE public.whatsapp_conversations SET assigned_to = NULL, pipeline_status = 'bot_active', ai_paused_until = now() + interval '1 hour' WHERE id = v_conv;
  PERFORM pg_temp.igual(pg_temp.recebe('h2', 'oi'), 'sofia', 'pausada');
  UPDATE public.whatsapp_conversations SET ai_paused_until = NULL, status = 'closed' WHERE id = v_conv;
  PERFORM pg_temp.igual(pg_temp.recebe('h3', 'oi'), 'sofia', 'fechada');
  UPDATE public.whatsapp_conversations SET status = 'open' WHERE id = v_conv;
  INSERT INTO private.brizu_bloqueio_da_ficha(client_id, vale_ate, motivo) VALUES (pg_temp.id('ficha'), now() + interval '1 day', 'outro');
  PERFORM pg_temp.igual(pg_temp.recebe('h4', 'oi'), 'sofia', 'número bloqueado');
  DELETE FROM private.brizu_bloqueio_da_ficha WHERE client_id = pg_temp.id('ficha');
  INSERT INTO private.sofia_propostas_whatsapp(shop_id, conversation_id, client_id) VALUES (v_loja, v_conv, pg_temp.id('ficha'));
  PERFORM pg_temp.igual(pg_temp.recebe('h5', 'oi, pode ser'), 'sofia', 'a Sofia espera o sim');
  DELETE FROM private.sofia_propostas_whatsapp WHERE conversation_id = v_conv;
  PERFORM pg_temp.igual(pg_temp.recebe('h6', 'oi, quero falar com um atendente'), 'sofia', 'pediu atendente');
  UPDATE public.whatsapp_conversations SET human_requested = false, ai_paused_until = NULL, pipeline_status = 'bot_active' WHERE id = v_conv;
  PERFORM pg_temp.igual(pg_temp.recebe('h7', 'oi'), 'regra:1:Olá!', 'conversa livre de novo: os silêncios acima não eram o limite de uma hora');
  PERFORM pg_temp.passa_uma_hora();
  PERFORM pg_temp.igual(pg_temp.recebe('v1', 'oi', 'conv_vencida'), 'sofia', 'plano vencido: a mensagem entra e nada sai');
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.whatsapp_message_logs WHERE kind = 'resposta_automatica_falhou' AND shop_id IN (v_loja, pg_temp.id('vencida'))),
    '0', 'nenhum destes silêncios foi defeito');

  -- 6) na hora de enviar
  PERFORM pg_temp.igual(public.brizu_resposta_automatica_vale(v_loja, v_id)::text, 'true', 'vale');
  PERFORM pg_temp.igual(public.brizu_resposta_automatica_vale(pg_temp.id('vencida'), v_id)::text, 'false', 'de outra loja');
  UPDATE public.whatsapp_conversations SET human_requested = true WHERE id = v_conv;
  PERFORM pg_temp.igual(public.brizu_resposta_automatica_vale(v_loja, v_id)::text, 'false', 'a equipe foi chamada');
  UPDATE public.whatsapp_conversations SET human_requested = false, ai_paused_until = NULL, pipeline_status = 'bot_active' WHERE id = v_conv;
  PERFORM pg_temp.igual(public.brizu_resposta_automatica_vale(v_loja, v_id)::text, 'true', 'devolvida ao automático');
  UPDATE public.whatsapp_messages SET created_at = now() - interval '16 minutes' WHERE id = v_id;
  PERFORM pg_temp.igual(public.brizu_resposta_automatica_vale(v_loja, v_id)::text, 'false', 'passou de 15 minutos');

  -- 7) API oficial: a mensagem já está gravada. Repetir não responde duas vezes; de outra loja, nada
  INSERT INTO public.whatsapp_messages(conversation_id, shop_id, direction, body, external_id, status) VALUES (v_conv, v_loja, 'inbound', 'oi', 'm1', 'delivered');
  PERFORM pg_temp.igual(public.brizu_resposta_automatica(pg_temp.id('vencida'), 'm1')::text, 'false', 'Meta, outra loja');
  PERFORM pg_temp.igual(public.brizu_resposta_automatica(v_loja, 'm1')::text, 'true', 'Meta');
  PERFORM pg_temp.igual(public.brizu_resposta_automatica(v_loja, 'm1')::text, 'true', 'Meta, reentrega');
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.outbox_events o JOIN public.whatsapp_messages m
    ON o.aggregate_id = private.brizu_id_da_resposta_automatica(m.id) WHERE m.external_id = 'm1' AND m.shop_id = v_loja), '1', 'Meta: um envio só');
  PERFORM pg_temp.igual((SELECT count(*)::text FROM public.sofia_dispatch_outbox s JOIN public.whatsapp_messages m ON m.id = s.message_id
    WHERE m.external_id = 'm1' AND m.shop_id = v_loja), '0', 'Meta: a Sofia não é chamada');
  -- no banco inteiro, só a gravação da Evolution põe mensagem na fila da Sofia
  PERFORM pg_temp.igual((SELECT string_agg(p.oid::regproc::text, ',') FROM pg_proc p
    WHERE p.prosrc ~* 'insert\s+into\s+(public\.)?sofia_dispatch_outbox\M'), 'persist_whatsapp_message_with_sofia_outbox', 'quem enfileira a Sofia');
  PERFORM pg_temp.passa_uma_hora();

  -- 8) o teto da loja, e a mensagem que não se perde quando a regra quebra
  INSERT INTO public.rate_limit_buckets(key, window_start, count, updated_at) VALUES ('wa:regra:loja:' || v_loja, now(), 60, now())
    ON CONFLICT (key) DO UPDATE SET window_start = now(), count = 60;
  PERFORM pg_temp.igual(pg_temp.recebe('t1', 'oi'), 'sofia', 'acima de 60 por minuto');
  UPDATE public.rate_limit_buckets SET window_start = window_start - interval '2 hours', expira_em = expira_em - interval '2 hours' WHERE key = 'wa:regra:loja:' || v_loja;
  PERFORM pg_temp.igual(pg_temp.recebe('t2', 'oi'), 'regra:1:Olá!', 'passado o minuto, a regra não perdeu a vez');
  PERFORM pg_temp.passa_uma_hora();
  ALTER TABLE public.outbox_events ADD CONSTRAINT prova_quebra CHECK (payload ->> 'resposta_automatica' IS NULL) NOT VALID;
  PERFORM pg_temp.igual(pg_temp.recebe('q1', 'oi'), 'sofia', 'a regra quebrou, a mensagem entrou');
  PERFORM pg_temp.igual((SELECT count(*) || ':' || min(payload ->> 'codigo') FROM public.whatsapp_message_logs WHERE kind = 'resposta_automatica_falhou' AND shop_id = v_loja),
    '1:23514', 'e o defeito ficou anotado');
END $$;

-- 9) só o servidor
DO $$
DECLARE f text; p text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.brizu_resposta_automatica(uuid,text)', 'public.brizu_resposta_automatica_vale(uuid,uuid)'] LOOP
    PERFORM pg_temp.igual(has_function_privilege('service_role', f, 'EXECUTE')::text, 'true', f);
    FOREACH p IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      PERFORM pg_temp.igual(has_function_privilege(p, f, 'EXECUTE')::text, 'false', p || ' ' || f);
    END LOOP;
  END LOOP;
  PERFORM pg_temp.igual(has_function_privilege('service_role', 'private.brizu_responder_pela_regra(uuid,uuid,uuid,boolean)', 'EXECUTE')::text, 'false', 'a decisão é interna');
END $$;
ROLLBACK;
