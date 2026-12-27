-- Rotinas do app agendadas pela migração 20261124002850 (R45), no banco EM VIGOR:
--   - os seis agendadores devolvem true e deixam as nove rotinas ativas, únicas,
--     no horário certo e com o comando EXATO que a trava do deploy exige (MD5;
--     tests/unit/rotinas-do-app-agendadas.test.ts confere que a trava traz os
--     mesmos MD5 desta lista);
--   - consertam a rotina estragada (horário, comando, ativa) e desagendam a do
--     legado com outro nome que chama a MESMA rota; não tocam numa rota de nome
--     parecido (barber-reminders-extra);
--   - permissões: só o servidor agenda; a função interna nem o servidor chama;
--   - a função interna recusa nome, horário ou rota fora do formato;
--   - sem segredo válido no Vault, devolve false e não mexe na rotina;
--   - a fila das respostas da Sofia (rodando a cada minuto): duas execuções
--     seguidas não pegam a mesma mensagem (claim com lease) e, sem nada
--     pendente, o claim não devolve nada; na ativação, a resposta pendente com
--     mais de 15 min vira 'dead' (não sai em rajada) e a recente fica.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  r record;
  v_n int;
BEGIN
  -- banco novo sem os segredos do deploy: sentinelas NESTA transação (desfeita)
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL') THEN
    PERFORM vault.create_secret('https://hook.invalid', 'BARBER_HOOK_BASE_URL');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET') THEN
    PERFORM vault.create_secret(repeat('s', 40), 'CRON_SECRET');
  END IF;

  -- rotina do legado com outro nome e a MESMA rota; e uma de rota parecida
  PERFORM cron.schedule('dz23-prova-legado-lembretes', '*/15 * * * *',
    $c$SELECT net.http_post(url := 'https://hook.invalid/api/public/hooks/barber-reminders', body := '{}'::jsonb)$c$);
  PERFORM cron.schedule('brizu-prova-outra-rota', '0 1 * * *',
    $c$SELECT net.http_post(url := 'https://hook.invalid/api/public/hooks/barber-reminders-extra', body := '{}'::jsonb)$c$);
  -- a rotina já existente, estragada: a função é quem a deixa certa
  PERFORM cron.alter_job(j.jobid, schedule := '0 0 1 1 *', command := 'SELECT 1', active := false)
     FROM cron.job j WHERE j.jobname = 'brizu-lembretes';

  IF public.brizu_agendar_lembretes() IS DISTINCT FROM true
     OR public.brizu_agendar_pedidos_de_avaliacao() IS DISTINCT FROM true
     OR public.brizu_agendar_rotinas_da_sofia() IS DISTINCT FROM true
     OR public.brizu_agendar_fila_da_sofia() IS DISTINCT FROM true
     OR public.brizu_agendar_blog() IS DISTINCT FROM true
     OR public.brizu_agendar_limpeza_plataforma() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'um agendador das rotinas do app não agendou (pg_cron ou pg_net ausentes?)';
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
      ('brizu-blog', '0 11 * * *', 'c9ee36a9d74c8228d367d456f0bf9274'),
      ('brizu-fila-da-sofia', '* * * * *', '3c81f3314846a8faff1dd704b9c74e19'),
      ('brizu-lembretes', '*/15 * * * *', '47cb60365ec87cd20359672b033c572b'),
      ('brizu-limpeza-plataforma', '0 3 * * *', '4c9eed6c129903c9038cee1e3a1d138e'),
      ('brizu-pedidos-de-avaliacao', '0 * * * *', 'f9814c4de1d1be1e36e0a74d1a71f7f0'),
      ('brizu-sofia-alertas-retorno', '15 3 * * *', 'dbf2139f910ded2fe1f5d5d28cf28d0c'),
      ('brizu-sofia-backtest-retorno', '45 4 * * 0', '5a0a2bd098e1da0117abb19b015265d7'),
      ('brizu-sofia-conteudo', '0 4 * * *', '31911de9542d7fd80389c83ac4a3740b'),
      ('brizu-sofia-insights', '0 3 * * *', '448f24c36e711b434670cd1507621f1e')
    ) AS e(nome, agenda, md5_comando)
  LOOP
    SELECT count(*) INTO v_n FROM cron.job j
     WHERE j.jobname = r.nome AND j.active AND j.schedule = r.agenda
       AND md5(replace(j.command, chr(13) || chr(10), chr(10))) = r.md5_comando;
    IF v_n <> 1 OR (SELECT count(*) FROM cron.job j WHERE j.jobname = r.nome) <> 1 THEN
      RAISE EXCEPTION 'rotina % não é a que o portão de deploy exige (ativa, única, às %, MD5 %)',
        r.nome, r.agenda, r.md5_comando;
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dz23-prova-legado-lembretes') THEN
    RAISE EXCEPTION 'a rotina do legado que chama barber-reminders continuou agendada (a rota rodaria duas vezes)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-prova-outra-rota') THEN
    RAISE EXCEPTION 'a rotina de outra rota (barber-reminders-extra) foi desagendada por engano';
  END IF;

  -- só o servidor agenda; a função interna, nem ele
  FOR r IN SELECT unnest(ARRAY['brizu_agendar_lembretes', 'brizu_agendar_pedidos_de_avaliacao',
                               'brizu_agendar_rotinas_da_sofia', 'brizu_agendar_fila_da_sofia',
                               'brizu_agendar_blog', 'brizu_agendar_limpeza_plataforma']) AS f
  LOOP
    IF has_function_privilege('anon', format('public.%I()', r.f), 'EXECUTE')
       OR has_function_privilege('authenticated', format('public.%I()', r.f), 'EXECUTE')
       OR NOT has_function_privilege('service_role', format('public.%I()', r.f), 'EXECUTE') THEN
      RAISE EXCEPTION 'permissão errada em public.%(): só o service_role executa', r.f;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'private.brizu_agendar_rotina_do_app(text, text, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_agendar_rotina_do_app(text, text, text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'private.brizu_agendar_rotina_do_app(text, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a função interna de agendamento não pode ser chamada de fora';
  END IF;

  -- nome, horário ou rota fora do formato: recusa antes de mexer em qualquer rotina
  FOR r IN SELECT * FROM (VALUES
      ('outro-nome', '* * * * *', 'barber-reminders'),
      ('brizu-prova', '* * * * *', 'barber-reminders''; select 1; --'),
      ('brizu-prova', '* * * *', 'barber-reminders'),
      ('brizu-prova', '* * * * * ;', 'barber-reminders')
    ) AS e(nome, agenda, rota)
  LOOP
    BEGIN
      PERFORM private.brizu_agendar_rotina_do_app(r.nome, r.agenda, r.rota);
      RAISE EXCEPTION 'aceitou fora do formato: % / % / %', r.nome, r.agenda, r.rota;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'brizu_agendar_rotina_do_app: nome, horário ou rota fora do formato%' THEN
        RAISE;
      END IF;
    END;
  END LOOP;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-prova') THEN
    RAISE EXCEPTION 'uma chamada fora do formato agendou rotina';
  END IF;

  RAISE NOTICE 'rotinas do app agendadas OK';
END $$;

-- A fila das respostas da Sofia: claim com lease. Mensagem própria desta prova.
DO $$
DECLARE
  v_dono uuid := gen_random_uuid();
  v_loja uuid;
  v_conversa uuid;
  v_msg uuid;
  v_item uuid;
  v_n int;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dono, 'prova-rotinas-do-app-' || v_dono || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, ai_auto_reply_enabled)
  VALUES (ARRAY['barbearia'], v_dono, 'Prova Rotinas do App', 'prova-rotinas-do-app-' || replace(v_dono::text, '-', ''),
          now() + interval '10 days', true)
  RETURNING id INTO v_loja;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name)
  VALUES (v_loja, '5523900000001', 'Prova Fila') RETURNING id INTO v_conversa;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  VALUES (v_conversa, v_loja, 'inbound', 'oi') RETURNING id INTO v_msg;
  INSERT INTO public.sofia_dispatch_outbox (shop_id, conversation_id, message_id, idempotency_key, payload)
  VALUES (v_loja, v_conversa, v_msg, 'prova-rotinas-do-app-' || v_msg, '{}'::jsonb)
  RETURNING id INTO v_item;

  -- a rota chama o claim como service_role
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  SELECT count(*) INTO v_n FROM public.claim_sofia_dispatch_outbox(100) c WHERE c.id = v_item;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'a primeira execução não pegou a mensagem pendente';
  END IF;
  IF (SELECT status FROM public.sofia_dispatch_outbox WHERE id = v_item) IS DISTINCT FROM 'processing' THEN
    RAISE EXCEPTION 'o claim não marcou a mensagem como em processamento';
  END IF;
  -- a execução do minuto seguinte, com a primeira ainda processando
  SELECT count(*) INTO v_n FROM public.claim_sofia_dispatch_outbox(100) c WHERE c.id = v_item;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'duas execuções seguidas pegaram a mesma mensagem (resposta dupla)';
  END IF;

  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  RAISE NOTICE 'fila da Sofia: claim único OK';

  -- expiração na ativação: o pendente antigo vira 'dead' com o motivo; o
  -- recente e o que está em processamento agora ficam
  DECLARE
    v_msg_antiga uuid;
    v_msg_nova uuid;
    v_antigo uuid;
    v_novo uuid;
    v_expiradas int;
  BEGIN
    INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    VALUES (v_conversa, v_loja, 'inbound', 'antiga') RETURNING id INTO v_msg_antiga;
    INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
    VALUES (v_conversa, v_loja, 'inbound', 'nova') RETURNING id INTO v_msg_nova;
    INSERT INTO public.sofia_dispatch_outbox (shop_id, conversation_id, message_id, idempotency_key, payload, created_at)
    VALUES (v_loja, v_conversa, v_msg_antiga, 'prova-rotinas-do-app-' || v_msg_antiga, '{}'::jsonb, now() - interval '3 days')
    RETURNING id INTO v_antigo;
    INSERT INTO public.sofia_dispatch_outbox (shop_id, conversation_id, message_id, idempotency_key, payload)
    VALUES (v_loja, v_conversa, v_msg_nova, 'prova-rotinas-do-app-' || v_msg_nova, '{}'::jsonb)
    RETURNING id INTO v_novo;
    UPDATE public.sofia_dispatch_outbox SET created_at = now() - interval '3 days' WHERE id = v_item;

    v_expiradas := private.brizu_expirar_fila_da_sofia_antiga(interval '15 minutes');
    IF v_expiradas < 1
       OR (SELECT status || '|' || coalesce(last_error, '') FROM public.sofia_dispatch_outbox WHERE id = v_antigo)
          IS DISTINCT FROM 'dead|SOFIA_EXPIRADA_NA_ATIVACAO_DA_FILA' THEN
      RAISE EXCEPTION 'a resposta antiga da Sofia não expirou (sairia em rajada)';
    END IF;
    IF (SELECT status FROM public.sofia_dispatch_outbox WHERE id = v_novo) IS DISTINCT FROM 'pending' THEN
      RAISE EXCEPTION 'a expiração pegou uma resposta recente';
    END IF;
    IF (SELECT status FROM public.sofia_dispatch_outbox WHERE id = v_item) IS DISTINCT FROM 'processing' THEN
      RAISE EXCEPTION 'a expiração tirou uma resposta que está sendo entregue agora';
    END IF;
    BEGIN
      PERFORM private.brizu_expirar_fila_da_sofia_antiga(interval '1 minute');
      RAISE EXCEPTION 'aceitou idade menor que 5 minutos';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'brizu_expirar_fila_da_sofia_antiga: idade mínima%' THEN
        RAISE;
      END IF;
    END;
    IF has_function_privilege('service_role', 'private.brizu_expirar_fila_da_sofia_antiga(interval)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'private.brizu_expirar_fila_da_sofia_antiga(interval)', 'EXECUTE') THEN
      RAISE EXCEPTION 'a expiração da fila não pode ser chamada de fora';
    END IF;
  END;
  RAISE NOTICE 'fila da Sofia: expiração na ativação OK';
END $$;

-- Sobra que a limpeza não pega (URL montada por concatenação): o agendador
-- recusa sem agendar e a rotina atual fica como estava.
DO $$
DECLARE
  v_antes record;
BEGIN
  SELECT jobid, schedule, command, active INTO STRICT v_antes FROM cron.job WHERE jobname = 'brizu-lembretes';
  PERFORM cron.schedule('dz23-prova-concatenada', '0 2 * * *',
    $c$SELECT net.http_post(url := 'https://hook.invalid/api/public/hooks/' || 'barber-reminders', body := '{}'::jsonb)$c$);
  BEGIN
    PERFORM public.brizu_agendar_lembretes();
    RAISE EXCEPTION 'agendou com uma sobra chamando a mesma rota';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%outra rotina chama a rota barber-reminders: dz23-prova-concatenada%' THEN
      RAISE;
    END IF;
  END;
  IF NOT EXISTS (
       SELECT 1 FROM cron.job
        WHERE jobid = v_antes.jobid AND jobname = 'brizu-lembretes' AND schedule = v_antes.schedule
          AND command = v_antes.command AND active = v_antes.active) THEN
    RAISE EXCEPTION 'a recusa por sobra mexeu na rotina brizu-lembretes';
  END IF;
  PERFORM cron.unschedule('dz23-prova-concatenada');
  RAISE NOTICE 'sobra concatenada: recusa sem agendar OK';
END $$;

-- Troca atômica: se algo falha depois do unschedule (como um schedule que
-- falhasse), o unschedule é desfeito junto e a rotina antiga continua igual.
DO $$
DECLARE
  v_antes record;
BEGIN
  SELECT jobid, schedule, command, active INTO STRICT v_antes FROM cron.job WHERE jobname = 'brizu-lembretes';
  BEGIN
    PERFORM cron.unschedule(v_antes.jobid);
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-lembretes') THEN
      RAISE EXCEPTION 'o unschedule não tirou a rotina';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'falha simulada depois do unschedule';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN
    NULL;
  END;
  IF NOT EXISTS (
       SELECT 1 FROM cron.job
        WHERE jobid = v_antes.jobid AND jobname = 'brizu-lembretes' AND schedule = v_antes.schedule
          AND command = v_antes.command AND active = v_antes.active) THEN
    RAISE EXCEPTION 'falha depois do unschedule deixou a rotina brizu-lembretes ausente ou diferente';
  END IF;
  RAISE NOTICE 'troca atômica: falha devolve a rotina OK';
END $$;

-- URL do Vault fora da regra da trava do deploy (caminho, barra no fim, porta
-- inválida, http público, host sem ponto): devolve false e não mexe na rotina.
DO $$
DECLARE
  v_id uuid;
  v_original text;
  v_antes text;
  v_url text;
BEGIN
  SELECT id, decrypted_secret INTO v_id, v_original
    FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL';
  SELECT command INTO v_antes FROM cron.job WHERE jobname = 'brizu-blog';
  FOREACH v_url IN ARRAY ARRAY['https://app.exemplo.com.br/caminho', 'https://app.exemplo.com.br/',
                               'https://app.exemplo.com.br:70000', 'http://app.exemplo.com.br',
                               'https://intranet', 'http://localhost:3100/x', 'https://app.exemplo.com.br?x=1']
  LOOP
    PERFORM vault.update_secret(v_id, v_url);
    IF public.brizu_agendar_blog() IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'agendou com BARBER_HOOK_BASE_URL fora da regra: %', v_url;
    END IF;
  END LOOP;
  IF (SELECT command FROM cron.job WHERE jobname = 'brizu-blog') IS DISTINCT FROM v_antes THEN
    RAISE EXCEPTION 'o agendador recusado mexeu na rotina existente';
  END IF;
  -- os formatos aceitos agendam
  FOREACH v_url IN ARRAY ARRAY['https://app.exemplo.com.br', 'https://app.exemplo.com.br:8443',
                               'http://host.docker.internal:3100']
  LOOP
    PERFORM vault.update_secret(v_id, v_url);
    IF public.brizu_agendar_blog() IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'recusou BARBER_HOOK_BASE_URL válida: %', v_url;
    END IF;
  END LOOP;
  PERFORM vault.update_secret(v_id, v_original);
  RAISE NOTICE 'URL fora da regra: nada agendado OK';
END $$;

-- Sem segredo válido no Vault: devolve false e não mexe na rotina já agendada.
-- (Por último: a transação inteira é desfeita.)
DO $$
DECLARE
  v_antes text;
BEGIN
  SELECT command INTO v_antes FROM cron.job WHERE jobname = 'brizu-blog';
  PERFORM vault.update_secret(s.id, 'curto') FROM vault.secrets s WHERE s.name = 'CRON_SECRET';
  IF public.brizu_agendar_blog() IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'agendou com CRON_SECRET curto';
  END IF;
  IF (SELECT command FROM cron.job WHERE jobname = 'brizu-blog') IS DISTINCT FROM v_antes THEN
    RAISE EXCEPTION 'o agendador recusado mexeu na rotina existente';
  END IF;
  RAISE NOTICE 'segredo inválido: nada agendado OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('dz23-prova-legado-lembretes', 'brizu-prova-outra-rota', 'brizu-prova'))
     OR EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-rotinas-do-app-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-rotinas-do-app-%') THEN
    RAISE EXCEPTION 'a prova das rotinas do app deixou dados para trás';
  END IF;
END $$;
