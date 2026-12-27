-- Conta parada não abre para quem herdou o número, e a conta do WhatsApp ganha e-mail sem perder nada (20261124003378).
--
-- Prova:
--   * O ATAQUE: número parado há 91 dias; quem herdou tem o código certo e cai numa conta nova: não vê a ficha, a sessão
--     antiga cai e o aparelho antigo para de receber aviso. Mesmo com horário marcado por fora ontem com esse número;
--   * pela API, quem herdou não lê horário (nem os marcados pela conta de antes), ponto, dependente nem cadastro;
--   * cliente com e-mail verdadeiro que confirmou o número por SMS: o código do WhatsApp não toca na conta;
--   * nada se perde: a ficha segue no estabelecimento com os pontos, e a plataforma devolve com registro;
--   * em uso há 89 dias, por sessão ou por horário marcado pela própria conta: entra como antes;
--   * quem herdou consegue agendar no mesmo estabelecimento;
--   * e-mail: código certo uma vez só, cinco tentativas, vencimento, 1 minuto entre pedidos; e-mail de outra conta não junta;
--   * com o e-mail verdadeiro, o código do WhatsApp abre a MESMA conta; se ela ganhar papel, não abre;
--   * ficha parada não se liga sozinha; o telefone guardado sai na exportação, vence e cai com a anonimização.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.conta(_email text, _criada timestamptz DEFAULT now()) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at)
  VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', _email, '', _criada, _criada);
  INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data, created_at, updated_at)
  VALUES (gen_random_uuid(), v, 'email', v::text, jsonb_build_object('sub', v, 'email', _email), _criada, _criada);
  RETURN v;
END $f$;

DO $$
DECLARE
  v_tag constant text := replace(gen_random_uuid()::text, '-', '');
  v_fone constant text := '5511973337801';
  v_dona uuid; v_loja uuid; v_prof uuid; v_serv uuid; v_velha uuid; v_nova uuid; v_ficha uuid; v_outra uuid; v_uso uuid;
  v_r text; v_n int; v_j jsonb; v_i int; v_dur int; v_ini timestamptz; v_reserva record;
BEGIN
  v_dona := pg_temp.conta('dona-' || v_tag || '@teste.invalid');
  -- a loja pronta para agendar da semente: quem herda precisa conseguir marcar de verdade
  SELECT s.id, ps.professional_id, sv.id, sv.duration_minutes INTO v_loja, v_prof, v_serv, v_dur
    FROM public.shops s
    JOIN public.services sv ON sv.shop_id = s.id AND sv.active
    JOIN public.professional_services ps ON ps.service_id = sv.id
   WHERE public.dz23_shop_ready_for_booking(s.id) ORDER BY s.created_at LIMIT 1;
  IF v_loja IS NULL THEN RAISE EXCEPTION 'sem loja pronta para agendar no banco de teste'; END IF;

  -- número que ninguém usou: conta nova, sem gravar nada
  IF public.brizu_conta_do_whatsapp(v_fone) <> 'wa_' || v_fone || '@dz23.local' THEN RAISE EXCEPTION 'número novo'; END IF;

  -- o ataque
  v_velha := pg_temp.conta('wa_' || v_fone || '@dz23.local', now() - interval '400 days');
  IF public.brizu_confirmar_telefone_whatsapp(v_velha, v_fone) <> 'confirmado' THEN RAISE EXCEPTION 'a conta de antes não provou o número'; END IF;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at)
  VALUES (v_loja, 'Pessoa de antes', '11973337801', v_velha, now() - interval '400 days') RETURNING id INTO v_ficha;
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points) VALUES (v_loja, v_ficha, 70);
  UPDATE auth.users SET last_sign_in_at = now() - interval '91 days' WHERE id = v_velha;
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, refreshed_at)
  VALUES (gen_random_uuid(), v_velha, now() - interval '200 days', now(), (now() - interval '91 days') AT TIME ZONE 'UTC');
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (v_velha, 'https://push.invalid/' || v_tag, 'p', 'a');
  -- por fora, com o número: não reacende a conta
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at)
  VALUES (v_loja, v_prof, v_serv, v_ficha, now() + interval '2 days', now() + interval '2 days 30 minutes', 'confirmed', 50, now() - interval '1 day');

  -- o que a própria pessoa de antes marcou, pela conta dela
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_ficha, now() - interval '92 days', now() - interval '92 days' + interval '30 minutes', 'completed', 50, now() - interval '95 days', v_velha);
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (v_loja, v_ficha, 'Bia');
  SET LOCAL session_replication_role = origin;

  v_r := public.brizu_conta_do_whatsapp(v_fone);
  IF v_r <> 'wa_' || v_fone || '@dz23.local' OR (SELECT email FROM auth.users WHERE id = v_velha) <> 'wa_guardada_' || v_velha || '@dz23.local'
     OR (SELECT phone FROM auth.users WHERE id = v_velha) IS NOT NULL THEN
    RAISE EXCEPTION 'a conta parada continuou com o número (%)', v_r;
  END IF;
  IF EXISTS (SELECT 1 FROM auth.identities WHERE user_id = v_velha AND identity_data ->> 'email' = 'wa_' || v_fone || '@dz23.local')
     OR EXISTS (SELECT 1 FROM auth.sessions WHERE user_id = v_velha)
     OR EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = v_velha) THEN
    RAISE EXCEPTION 'sobrou identidade, sessão ou aparelho da conta guardada';
  END IF;
  v_nova := pg_temp.conta(v_r);
  IF public.brizu_confirmar_telefone_whatsapp(v_nova, v_fone) <> 'confirmado' THEN RAISE EXCEPTION 'a conta nova não provou o número'; END IF;
  IF (SELECT auth_user_id FROM public.clients WHERE id = v_ficha) IS NOT NULL THEN RAISE EXCEPTION 'a ficha parada foi para quem herdou'; END IF;
  IF (SELECT points FROM public.loyalty_accounts WHERE client_id = v_ficha) <> 70 THEN RAISE EXCEPTION 'os pontos sumiram'; END IF;
  -- pela API, como quem herdou: nada do que era da outra pessoa, nem o que ela marcou pela própria conta (agendado_por)
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_nova, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  SELECT (SELECT count(*) FROM public.clients) + (SELECT count(*) FROM public.appointments) + (SELECT count(*) FROM public.loyalty_accounts)
         + (SELECT count(*) FROM public.atendidos_da_ficha) + (SELECT count(*) FROM public.brizu_minhas_fichas()) INTO v_n;
  PERFORM set_config('role', 'none', true);
  PERFORM set_config('request.jwt.claims', '', true);
  IF v_n <> 0 THEN RAISE EXCEPTION 'quem herdou lê % linha(s) da pessoa de antes', v_n; END IF;
  -- a segunda entrada seguida é na conta nova, e nada mais é guardado
  IF public.brizu_conta_do_whatsapp(v_fone) <> v_r OR (SELECT count(*) FROM private.brizu_conta_guardada WHERE telefone = v_fone) <> 1
     OR private.brizu_conta_da_entrada_whatsapp(v_fone) <> v_nova THEN
    RAISE EXCEPTION 'a entrada seguinte não abriu a conta nova';
  END IF;
  -- quem herdou consegue agendar ali, e não é barrado por "número de outra conta"
  FOR v_ini IN SELECT g FROM generate_series(date_trunc('day', now() + interval '50 days') + interval '9 hours',
                                             date_trunc('day', now() + interval '53 days') + interval '17 hours', interval '15 minutes') g LOOP
    SELECT * INTO v_reserva FROM public.book_appointment_guest_com_reserva(
      v_loja, v_prof, v_serv, v_ini, v_ini + make_interval(mins => v_dur), 'Quem herdou', '11973337801', NULL, NULL,
      'prova-3378-' || gen_random_uuid(), v_nova);
    EXIT WHEN v_reserva.ok;
    IF v_reserva.error NOT IN ('slot_taken', 'outside_business_hours', 'blocked', 'professional_busy_google_calendar') THEN
      RAISE EXCEPTION 'quem herdou o número não consegue agendar: %', v_reserva.error;
    END IF;
  END LOOP;
  IF v_reserva.ok IS NOT TRUE THEN RAISE EXCEPTION 'nenhum horário livre para a prova'; END IF;
  -- agendar não é a porta dos fundos: a ficha parada continua sem conta
  IF (SELECT auth_user_id FROM public.clients WHERE id = v_ficha) IS NOT NULL OR (SELECT user_id FROM public.clients WHERE id = v_ficha) IS NOT NULL THEN
    RAISE EXCEPTION 'agendar ligou a ficha parada a quem herdou (dona da ficha: % / nova: %, ficha da reserva: %)',
      (SELECT auth_user_id FROM public.clients WHERE id = v_ficha), v_nova, v_reserva.client_id = v_ficha;
  END IF;

  -- exportação, anonimização e prazo do telefone guardado
  v_j := public.exportar_dados_do_titular(v_velha, NULL, NULL);
  IF v_j::text NOT LIKE '%"telefone_guardado": "' || v_fone || '"%' THEN RAISE EXCEPTION 'a exportação não diz o telefone guardado'; END IF;
  -- a plataforma devolve, com registro; sem motivo, não
  BEGIN
    PERFORM private.brizu_devolver_conta_guardada(v_velha, 'ok');
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'devolveu sem motivo';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  v_n := private.brizu_devolver_conta_guardada(v_velha, 'documento conferido em chamada');
  IF v_n <> 1 OR (SELECT auth_user_id FROM public.clients WHERE id = v_ficha) <> v_velha
     OR NOT EXISTS (SELECT 1 FROM public.platform_audit_log WHERE action = 'conta.guardada_devolvida' AND target_user_id = v_velha) THEN
    RAISE EXCEPTION 'a devolução não religou a ficha ou não registrou';
  END IF;
  -- no aparelho de sempre dela (20261124003479)
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v_velha, v_velha, now() - interval '100 days', now(), 'aal1');
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, provado_em) VALUES (v_velha, repeat('d', 64), now() - interval '100 days', now());
  INSERT INTO private.brizu_sessoes_do_aparelho (session_id, user_id, segredo_hash) VALUES (v_velha, v_velha, repeat('d', 64));
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_velha, 'role', 'authenticated', 'session_id', v_velha)::text, true);
  IF NOT public.brizu_ficha_mostra(v_ficha, NULL) THEN RAISE EXCEPTION 'a conta devolvida não vê o próprio histórico'; END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO private.brizu_conta_guardada (user_id, telefone, fichas, guardada_em) VALUES
    (v_velha, v_fone, ARRAY[v_ficha], now()), (v_dona, '5511900000000', '{}', now() - interval '13 months');
  v_j := private.brizu_descartar_vencidos();
  IF v_j -> 'falhas' <> '{}'::jsonb OR EXISTS (SELECT 1 FROM private.brizu_conta_guardada WHERE user_id = v_dona) THEN RAISE EXCEPTION 'prazo de 12 meses: %', v_j; END IF;
  UPDATE public.clients SET anonimizada_em = now() WHERE id = v_ficha;
  IF EXISTS (SELECT 1 FROM private.brizu_conta_guardada WHERE user_id = v_velha) THEN RAISE EXCEPTION 'a ficha foi anonimizada e o telefone ficou guardado'; END IF;

  -- duas contas paradas do mesmo número (a de e-mail verdadeiro e a do endereço interno): as duas são guardadas
  v_outra := pg_temp.conta('par-' || v_tag || '@teste.invalid', now() - interval '400 days');
  UPDATE auth.users SET phone = '5511973337820', phone_confirmed_at = now() - interval '400 days' WHERE id = v_outra;
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor, origem) VALUES (v_outra, 'phone', '11973337820', 'whatsapp')
  ON CONFLICT (user_id, canal) DO UPDATE SET valor = EXCLUDED.valor, origem = 'whatsapp';
  v_uso := pg_temp.conta('wa_5511973337820@dz23.local', now() - interval '400 days');
  IF private.brizu_conta_da_entrada_whatsapp('5511973337820') <> v_outra THEN RAISE EXCEPTION 'a conta com e-mail verdadeiro devia vir primeiro'; END IF;
  PERFORM public.brizu_conta_do_whatsapp('5511973337820');
  IF (SELECT count(*) FROM private.brizu_conta_guardada WHERE user_id IN (v_outra, v_uso)) <> 2
     OR (SELECT email FROM auth.users WHERE id = v_outra) <> 'par-' || v_tag || '@teste.invalid' THEN
    RAISE EXCEPTION 'a segunda conta parada do número continuou aberta, ou a primeira perdeu o e-mail';
  END IF;

  -- cliente com e-mail verdadeiro, que confirmou o número por SMS: o código do WhatsApp nunca abriu a conta dela, e segue sem abrir
  v_outra := pg_temp.conta('sms-' || v_tag || '@teste.invalid');
  UPDATE auth.users SET phone = '5511973337840', phone_confirmed_at = now(), encrypted_password = 'x' WHERE id = v_outra;
  v_r := public.brizu_conta_do_whatsapp('5511973337840');
  v_uso := pg_temp.conta(v_r);
  IF v_r <> 'wa_5511973337840@dz23.local' OR public.brizu_confirmar_telefone_whatsapp(v_uso, '5511973337840') <> 'numero_de_outra_conta'
     OR (SELECT phone FROM auth.users WHERE id = v_outra) IS DISTINCT FROM '5511973337840'
     OR (SELECT encrypted_password FROM auth.users WHERE id = v_outra) <> 'x' THEN
    RAISE EXCEPTION 'o código do WhatsApp mexeu na conta de quem tem e-mail verdadeiro';
  END IF;

  -- em uso: por sessão renovada há 89 dias, e por horário marcado pela própria conta
  FOREACH v_i IN ARRAY ARRAY[1, 2] LOOP
    v_uso := pg_temp.conta('wa_551197333781' || v_i || '@dz23.local', now() - interval '400 days');
    UPDATE auth.users SET last_sign_in_at = now() - interval '300 days' WHERE id = v_uso;
    IF v_i = 1 THEN
      INSERT INTO auth.sessions (id, user_id, created_at, updated_at, refreshed_at)
      VALUES (gen_random_uuid(), v_uso, now() - interval '300 days', now(), (now() - interval '89 days') AT TIME ZONE 'UTC');
    ELSE
      SET LOCAL session_replication_role = replica;
      INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at, agendado_por)
      VALUES (v_loja, v_prof, v_serv, v_ficha, now() + interval '9 days', now() + interval '9 days 30 minutes', 'confirmed', 50, now() - interval '89 days', v_uso);
      SET LOCAL session_replication_role = origin;
    END IF;
    PERFORM public.brizu_conta_do_whatsapp('551197333781' || v_i);
    IF EXISTS (SELECT 1 FROM private.brizu_conta_guardada WHERE user_id = v_uso) THEN RAISE EXCEPTION 'conta em uso foi guardada (%)', v_i; END IF;
  END LOOP;

  -- ficha sem conta parada há 91 dias não se liga; com movimento, liga
  FOREACH v_i IN ARRAY ARRAY[91, 30] LOOP
    INSERT INTO public.clients (shop_id, name, phone, created_at) VALUES (v_loja, 'Sem conta', '119733378' || v_i, now() - make_interval(days => v_i)) RETURNING id INTO v_ficha;
    UPDATE private.brizu_ficha_criada SET criado_em = now() - make_interval(days => v_i) WHERE client_id = v_ficha;
    v_outra := pg_temp.conta('wa_55119733378' || v_i || '@dz23.local');
    PERFORM public.brizu_confirmar_telefone_whatsapp(v_outra, '55119733378' || v_i);
    IF ((SELECT auth_user_id FROM public.clients WHERE id = v_ficha) IS NOT NULL) <> (v_i = 30) THEN RAISE EXCEPTION 'ligação automática com % dias', v_i; END IF;
  END LOOP;

  -- e-mail e senha
  IF public.brizu_pedir_email_da_conta(v_dona, 'x@teste.invalid', 'h') <> 'nao_se_aplica' THEN RAISE EXCEPTION 'conta de e-mail pediu e-mail'; END IF;
  IF public.brizu_pedir_email_da_conta(v_nova, 'dona-' || v_tag || '@teste.invalid', 'h0') <> 'ja_existe' THEN RAISE EXCEPTION 'e-mail de outra conta'; END IF;
  IF public.brizu_pedir_email_da_conta(v_nova, 'eu-' || v_tag || '@teste.invalid', 'h1') <> 'aguarde' THEN RAISE EXCEPTION 'dois pedidos no mesmo minuto'; END IF;
  UPDATE private.brizu_email_a_confirmar SET pedido_em = now() - interval '2 minutes' WHERE user_id = v_nova;
  IF public.brizu_pedir_email_da_conta(v_nova, ' EU-' || v_tag || '@teste.invalid ', 'h1') <> 'enviar' THEN RAISE EXCEPTION 'pedido certo'; END IF;
  FOR v_i IN 1..4 LOOP
    IF public.brizu_conferir_email_da_conta(v_nova, 'errado') IS NOT NULL THEN RAISE EXCEPTION 'código errado passou'; END IF;
  END LOOP;
  IF public.brizu_conferir_email_da_conta(v_nova, 'h1') IS DISTINCT FROM 'eu-' || v_tag || '@teste.invalid' THEN RAISE EXCEPTION 'código certo na quinta'; END IF;
  IF public.brizu_conferir_email_da_conta(v_nova, 'h1') IS NOT NULL THEN RAISE EXCEPTION 'código usado duas vezes'; END IF;
  INSERT INTO private.brizu_email_a_confirmar (user_id, email, codigo_hash, tentativas) VALUES (v_nova, 'z@teste.invalid', 'h', 5);
  IF public.brizu_conferir_email_da_conta(v_nova, 'h') IS NOT NULL THEN RAISE EXCEPTION 'sexta tentativa'; END IF;
  UPDATE private.brizu_email_a_confirmar SET tentativas = 0, expira_em = now() - interval '1 second' WHERE user_id = v_nova;
  IF public.brizu_conferir_email_da_conta(v_nova, 'h') IS NOT NULL THEN RAISE EXCEPTION 'código vencido'; END IF;

  -- o Auth troca o e-mail; o código do WhatsApp segue abrindo a mesma conta
  UPDATE auth.users SET email = 'eu-' || v_tag || '@teste.invalid', encrypted_password = 'x', email_confirmed_at = now() WHERE id = v_nova;
  IF public.brizu_conta_do_whatsapp(v_fone) <> 'eu-' || v_tag || '@teste.invalid'
     OR public.brizu_confirmar_telefone_whatsapp(v_nova, v_fone) <> 'confirmado'
     OR (SELECT encrypted_password FROM auth.users WHERE id = v_nova) <> 'x' THEN
    RAISE EXCEPTION 'com o e-mail, o código do WhatsApp deixou de abrir a mesma conta ou apagou a senha';
  END IF;
  -- ganhou papel: o código não abre mais, e não guarda
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], v_nova, 'Agora administra', 'administra-' || v_tag);
  UPDATE auth.users SET created_at = now() - interval '400 days', last_sign_in_at = NULL WHERE id = v_nova;
  DELETE FROM public.appointments WHERE agendado_por = v_nova;
  IF NOT public.brizu_whatsapp_de_quem_administra(v_fone) OR public.brizu_conta_do_whatsapp(v_fone) <> 'eu-' || v_tag || '@teste.invalid'
     OR public.brizu_confirmar_telefone_whatsapp(v_nova, v_fone) <> 'conta_com_papel' THEN
    RAISE EXCEPTION 'conta com papel e e-mail verdadeiro abriu ou foi guardada pelo código do WhatsApp';
  END IF;

  -- nada disso é da API
  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE p.proname IN ('brizu_conta_do_whatsapp', 'brizu_pedir_email_da_conta', 'brizu_conferir_email_da_conta',
                       'brizu_devolver_conta_guardada', 'brizu_ultimo_uso_da_conta', 'brizu_conta_da_entrada_whatsapp')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v_n > 0 THEN RAISE EXCEPTION '% função(ões) aberta(s) à API', v_n; END IF;
END $$;

SELECT 'ok: conta parada fica guardada e a conta do WhatsApp ganha e-mail' AS resultado;
ROLLBACK;
