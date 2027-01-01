-- Ficha herdada (20261124003276): a ficha é de quem usava o número antes; quem prova o telefone hoje liga a
-- conta e NÃO recebe o que entrou antes, nem se mudar o e-mail da ficha, religar ou abrir outra conta, até a
-- gerência confirmar. Quem pagou continua recebendo o próprio pagamento.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    EXECUTE _sql INTO r;
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    RETURN 'ERRO ' || SQLSTATE;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN r;
END $$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_a constant uuid := gen_random_uuid();   -- usava o número; agendou e pagou logada (por e-mail)
  v_b constant uuid := gen_random_uuid();   -- herdou o número
  v_c constant uuid := gen_random_uuid();   -- segunda conta de B, só com e-mail
  v_e constant uuid := gen_random_uuid();   -- cliente ligada pelo e-mail que já estava na ficha
  v_f constant uuid := gen_random_uuid();   -- cria a própria ficha ao agendar
  v_g constant uuid := gen_random_uuid();   -- a equipe digitou o e-mail dela na ficha alheia
  v_ficha_g uuid;
  v_email_b text; v_email_c text; v_email_e text;
  v_loja uuid; v_prof uuid; v_serv uuid; v_ficha uuid; v_ficha_e uuid; v_nova uuid; v_ag uuid; v_conv uuid;
  v_exp text; v_r text;
  v_antes constant timestamptz := now() - interval '40 days';
BEGIN
  v_email_b := 'fh-b-' || v_b || '@teste.invalid';
  v_email_c := 'fh-c-' || v_c || '@teste.invalid';
  v_email_e := 'fh-e-' || v_e || '@teste.invalid';
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'fh-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_recepcao, v_gerente, v_a, v_f, v_g]) u;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  VALUES (v_b, v_email_b, now()), (v_c, v_email_c, now()), (v_e, v_email_e, now());
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor) VALUES
    (v_b, 'phone', '11988887777'), (v_e, 'phone', '11977776666'), (v_f, 'phone', '11955554444'), (v_g, 'phone', '11933332222');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Estúdio FH', 'prova-fh-' || replace(v_dona::text, '-', '')) RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_recepcao, 'reception'), (v_loja, v_gerente, 'manager');
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'P', true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;

  -- a ficha da pessoa anterior, com saúde, foto, conversa, horário e dois pagamentos
  INSERT INTO public.clients (shop_id, name, phone, email, birthday, created_at)
  VALUES (v_loja, 'ANTIGA-NOME', '11988887777', 'antiga-email@teste.invalid', '1980-03-02', v_antes)
  RETURNING id INTO v_ficha;
  INSERT INTO public.aesthetic_anamnesis (shop_id, client_id, answers, performed_by, created_at)
  VALUES (v_loja, v_ficha, '{"a":"ANTIGA-SAUDE"}', v_dona, v_antes);
  INSERT INTO public.hair_profiles (shop_id, client_id, notes, created_by, created_at)
  VALUES (v_loja, v_ficha, 'ANTIGA-CABELO', v_dona, v_antes);
  INSERT INTO public.client_photos (shop_id, client_id, kind, caption, storage_path, created_at)
  VALUES (v_loja, v_ficha, 'before', 'ANTIGA-FOTO', 'x', v_antes);
  INSERT INTO public.whatsapp_conversations (shop_id, client_id, phone, contact_name, status, ai_memory_summary, created_at, last_message_at)
  VALUES (v_loja, v_ficha, '5511988887777', 'ANTIGA-CONTATO', 'open', 'ANTIGA-RESUMO', v_antes, v_antes) RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status, created_at)
  VALUES (v_conv, v_loja, 'inbound', 'ANTIGA-MENSAGEM', 'read', v_antes);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at, atendido_nome)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_antes, v_antes + interval '1 hour', 'completed', 80, v_antes, 'ANTIGA-ATENDIDO');
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido, created_at)
  VALUES (v_loja, v_ficha, 'ANTIGA-APELIDO', v_antes);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_antes + interval '2 hours', v_antes + interval '3 hours', 'completed', 80, v_antes, v_a)
  RETURNING id INTO v_ag;
  INSERT INTO public.customer_payments (shop_id, client_id, customer_name, service_name, amount_cents, method, status, provider, created_at)
  VALUES (v_loja, v_ficha, 'X', 'ANTIGA-PAGO-SEM-CONTA', 1000, 'PIX', 'PAID', 'STRIPE', v_antes);
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents, method, status, provider, created_at)
  VALUES (v_loja, v_ag, v_ficha, 'X', 'ANTIGA-PAGO-LOGADA', 2000, 'PIX', 'PAID', 'STRIPE', v_antes);

  -- cliente de e-mail: o e-mail da conta já estava na ficha, informado por ela
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente, created_at)
  VALUES (v_loja, 'E', '11977776666', v_email_e, true, v_antes) RETURNING id INTO v_ficha_e;
  INSERT INTO public.hair_profiles (shop_id, client_id, notes, created_by, created_at)
  VALUES (v_loja, v_ficha_e, 'DA-E', v_dona, v_antes);
  INSERT INTO public.clients (shop_id, name, phone, email, created_at)
  VALUES (v_loja, 'G', '11933332222', 'fh-' || v_g || '@teste.invalid', v_antes) RETURNING id INTO v_ficha_g;
  SET LOCAL session_replication_role = origin;

  -- B prova o telefone e a conta é ligada
  UPDATE public.clients SET auth_user_id = v_b WHERE id = v_ficha;
  v_exp := public.exportar_dados_do_titular(v_b)::text;
  IF v_exp LIKE '%ANTIGA-%' OR v_exp LIKE '%1980%' THEN
    RAISE EXCEPTION 'B recebeu dado anterior: %', substring(v_exp from position('ANTIGA-' in v_exp) for 80);
  END IF;
  IF v_exp NOT LIKE '%Há registros anteriores%' THEN RAISE EXCEPTION 'falta o aviso'; END IF;

  -- quem pagou logada recebe o que pagou, mesmo sem a ficha
  v_exp := public.exportar_dados_do_titular(v_a)::text;
  IF v_exp NOT LIKE '%ANTIGA-PAGO-LOGADA%' OR v_exp LIKE '%ANTIGA-PAGO-SEM-CONTA%' OR v_exp LIKE '%ANTIGA-SAUDE%' THEN
    RAISE EXCEPTION 'exportação de quem pagou';
  END IF;

  -- o que entra DEPOIS da ligação é de B
  INSERT INTO public.hair_profiles (shop_id, client_id, notes, created_by, created_at)
  VALUES (v_loja, v_ficha, 'NOVA-DE-B', v_dona, now() + interval '1 second') ON CONFLICT DO NOTHING;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status, created_at)
  VALUES (v_conv, v_loja, 'inbound', 'NOVA-MENSAGEM', 'read', now() + interval '1 second');
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido, created_at)
  VALUES (v_loja, v_ficha, 'NOVO-APELIDO', now() + interval '1 second');
  v_exp := public.exportar_dados_do_titular(v_b)::text;
  IF v_exp NOT LIKE '%NOVA-MENSAGEM%' OR v_exp NOT LIKE '%NOVO-APELIDO%' OR v_exp LIKE '%ANTIGA-%' THEN RAISE EXCEPTION 'posterior à ligação'; END IF;
  -- nem a situação do cadastro antigo, nem a da conversa, nem a data da última mensagem
  IF jsonb_path_exists(v_exp::jsonb, '$.**.ultima_mensagem_em ? (@ != null)')
     OR jsonb_path_exists(v_exp::jsonb, '$.**.situacao ? (@ == "ativa" || @ == "arquivada" || @ == "open")') THEN
    RAISE EXCEPTION 'B recebeu situação ou data de conversa anterior';
  END IF;

  -- ataque a: B põe o próprio e-mail na ficha, desliga e liga de novo
  UPDATE public.clients SET email = v_email_b WHERE id = v_ficha;
  UPDATE public.clients SET email_informado_pelo_cliente = true WHERE id = v_ficha;
  UPDATE public.clients SET auth_user_id = NULL, user_id = NULL WHERE id = v_ficha;
  UPDATE public.clients SET auth_user_id = v_b WHERE id = v_ficha;
  IF public.brizu_titular_da_ficha(v_ficha) IS NOT NULL THEN RAISE EXCEPTION 'sem sessão não lê'; END IF;
  IF private.brizu_ficha_corte(v_ficha, v_b) = '-infinity' THEN RAISE EXCEPTION 'ataque a: religar liberou'; END IF;
  -- outra conta, agora casando o e-mail que B escreveu
  UPDATE public.clients SET email = v_email_c WHERE id = v_ficha;
  UPDATE public.clients SET email_informado_pelo_cliente = true WHERE id = v_ficha;
  UPDATE public.clients SET auth_user_id = NULL, user_id = NULL WHERE id = v_ficha;
  UPDATE public.clients SET auth_user_id = v_c WHERE id = v_ficha;
  IF private.brizu_ficha_corte(v_ficha, v_c) = '-infinity' THEN RAISE EXCEPTION 'ataque a: segunda conta liberou'; END IF;

  -- a marca de origem posta NA HORA de ligar não vale: conta o que estava antes
  UPDATE public.clients SET auth_user_id = v_g, email_informado_pelo_cliente = true WHERE id = v_ficha_g;
  IF private.brizu_ficha_corte(v_ficha_g, v_g) = '-infinity' THEN RAISE EXCEPTION 'e-mail de depois liberou'; END IF;

  -- ligada pelo e-mail que já estava lá: nada muda
  UPDATE public.clients SET auth_user_id = v_e WHERE id = v_ficha_e;
  IF public.exportar_dados_do_titular(v_e)::text NOT LIKE '%DA-E%' THEN RAISE EXCEPTION 'e-mail anterior vale'; END IF;
  -- ficha criada pelo próprio agendamento logado
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, user_id)
  VALUES (v_loja, 'Nova', '11955554444', v_f, v_f) RETURNING id INTO v_nova;
  IF private.brizu_ficha_corte(v_nova, v_f) <> '-infinity' THEN
    RAISE EXCEPTION 'ficha própria não se restringe';
  END IF;

  -- confirmação: só a gerência para cima, e desfazível
  UPDATE public.clients SET auth_user_id = NULL, user_id = NULL WHERE id = v_ficha;
  UPDATE public.clients SET auth_user_id = v_b WHERE id = v_ficha;
  v_r := pg_temp.como(v_recepcao, format('SELECT public.brizu_confirmar_titular_da_ficha(%L)::text', v_ficha));
  IF v_r <> 'ERRO 42501' THEN RAISE EXCEPTION 'recepção confirmou: %', v_r; END IF;
  v_r := pg_temp.como(v_b, format('SELECT public.brizu_confirmar_titular_da_ficha(%L)::text', v_ficha));
  IF v_r <> 'ERRO 42501' THEN RAISE EXCEPTION 'a própria pessoa confirmou: %', v_r; END IF;
  v_r := pg_temp.como(v_gerente, format('SELECT public.brizu_confirmar_titular_da_ficha(%L)::text', v_ficha));
  IF v_r NOT LIKE '%"restrita": false%' THEN RAISE EXCEPTION 'gerência: %', v_r; END IF;
  v_exp := public.exportar_dados_do_titular(v_b)::text;
  IF v_exp NOT LIKE '%ANTIGA-SAUDE%' THEN RAISE EXCEPTION 'confirmada recebe'; END IF;
  IF NOT jsonb_path_exists(v_exp::jsonb, '$.**.situacao ? (@ == "ativa")')
     OR NOT jsonb_path_exists(v_exp::jsonb, '$.**.situacao ? (@ == "open")') THEN
    RAISE EXCEPTION 'confirmada recebe a situação';
  END IF;
  -- a confirmação é do par ficha e conta
  IF private.brizu_ficha_corte(v_ficha, v_c) = '-infinity' THEN RAISE EXCEPTION 'confirmação passou de conta'; END IF;
  IF pg_temp.como(v_b, 'SELECT public.brizu_minhas_confirmacoes()::text') NOT LIKE '%Estúdio FH%' THEN
    RAISE EXCEPTION 'a pessoa vê a confirmação';
  END IF;
  v_r := pg_temp.como(v_gerente, format('SELECT public.brizu_desfazer_confirmacao_do_titular(%L)::text', v_ficha));
  IF v_r NOT LIKE '%"restrita": true%' THEN RAISE EXCEPTION 'desfazer: %', v_r; END IF;
  IF (SELECT count(*) FROM public.platform_audit_log WHERE target_shop_id = v_loja
       AND action LIKE 'ficha.titular_confirma%') <> 2 THEN RAISE EXCEPTION 'auditoria'; END IF;

  -- a equipe não cria ficha já ligada a uma conta (seria uma ficha sem restrição)
  v_r := pg_temp.como(v_gerente, format(
    'INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (%L, ''Z'', ''11922221111'', %L) RETURNING coalesce(auth_user_id::text, ''sem conta'')', v_loja, v_a));
  IF v_r NOT LIKE 'ERRO %' AND v_r <> 'sem conta' THEN RAISE EXCEPTION 'equipe criou ficha ligada: %', v_r; END IF;

  -- fechado para a API
  IF has_table_privilege('authenticated', 'private.brizu_ficha_ligada', 'SELECT')
     OR has_function_privilege('authenticated', 'private.brizu_ficha_corte(uuid, uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_confirmar_titular_da_ficha(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'aberto para a API';
  END IF;

  UPDATE public.clients SET anonimizada_em = now(), auth_user_id = NULL, user_id = NULL WHERE id = v_ficha;
  IF EXISTS (SELECT 1 FROM private.brizu_ficha_ligada WHERE client_id = v_ficha) THEN
    RAISE EXCEPTION 'anonimizar apaga';
  END IF;
END $$;

ROLLBACK;
