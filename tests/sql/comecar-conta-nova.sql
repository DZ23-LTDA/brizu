-- Começar uma conta nova num número que já tinha conta só de WhatsApp (20261124003565, item 1.286).
--
-- Prova, com a sessão no token, como pela API:
--   * quem herdou o número sai da conta antiga e começa uma vazia; a antiga fica inteira, dentro do aparelho dela;
--   * o que nasceu neste aparelho vai junto, e nada de antes; com outro aparelho em uso, nada vai;
--   * o sinal pago segue com o horário; ficha, pontos e pagamento não mudam de dono;
--   * a conta nova marca no estabelecimento em que a ficha antiga tem o número, sem ver nem ganhar essa ficha;
--   * com a ficha de mais alguém no número, ou sem provar o número, o horário vai para a ficha a conferir, com a mesma resposta;
--   * começar outra conta não tira o bloqueio do número;
--   * ATAQUES: aparelho confirmado, conta com papel, sessão alheia, segundo clique, terceira troca no mês e chamada pela API.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid, _sessao text, _sql text) RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub', _uid, 'role', 'authenticated', 'session_id', _sessao))::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := 'ERRO ' || SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS NULL OR _veio NOT LIKE _espera THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;
CREATE FUNCTION pg_temp.sessao(_conta uuid, _em timestamptz, _segredo text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v, _conta, _em, _em, 'aal1');
  SET LOCAL session_replication_role = origin;
  IF _segredo IS NOT NULL THEN
    PERFORM pg_temp.como(_conta, v::text, format('SELECT public.brizu_reconhecer_aparelho(%L)::text', _segredo));
  END IF;
  RETURN v::text;
END $f$;
-- como o servidor: a conta do número, criada pelo Auth se preciso, e a prova do telefone
CREATE FUNCTION pg_temp.entra(_fone text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid; v_email text := public.brizu_conta_do_whatsapp(_fone);
BEGIN
  SELECT id INTO v FROM auth.users WHERE email = v_email;
  IF v IS NULL THEN
    v := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at, created_at) VALUES (v, v_email, now(), now());
  END IF;
  PERFORM pg_temp.quer('prova do telefone', public.brizu_confirmar_telefone_whatsapp(v, _fone), 'confirmado');
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.marca(_loja uuid, _pro uuid, _serv uuid, _em timestamptz, _fone text, _conta uuid) RETURNS TABLE (ok boolean, horario uuid, ficha uuid, erro text)
LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('brizu.agendamento_conta', coalesce(_conta::text, ''), true);
  RETURN QUERY SELECT * FROM public.book_appointment_guest(_loja, _pro, _serv, _em, _em + interval '30 minutes', 'Bruno Herdeiro', _fone, NULL, NULL, NULL, NULL, NULL);
  PERFORM set_config('brizu.agendamento_conta', '', true);
END $f$;

DO $$
DECLARE
  fone constant text := '5511933347961'; f_papel constant text := '5511933347962'; f_dois constant text := '5511933347963'; f_email constant text := '5511933347964';
  v_velha constant uuid := gen_random_uuid(); v_papel constant uuid := gen_random_uuid(); v_dois constant uuid := gen_random_uuid();
  v_dona constant uuid := gen_random_uuid(); v_email constant uuid := gen_random_uuid(); v_nova uuid; v_x uuid;
  dela constant text := repeat('a', 64); dele constant text := repeat('b', 64);
  s_dela text; s_dele text; s_papel text; s_nova text;
  v_loja uuid; v_outra uuid; v_pro uuid; v_pro2 uuid; v_serv uuid; v_serv2 uuid; v_ficha uuid; v_solta uuid;
  h_antes uuid; h_dele uuid; h_passado uuid; v_j jsonb; r record; v_dia timestamptz; v_n integer;
BEGIN
  v_dia := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '3 days 10 hours') AT TIME ZONE 'America/Sao_Paulo';
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, created_at) VALUES
    (v_dona, 'cn-' || v_dona || '@teste.invalid', now(), NULL, NULL, now() - interval '1 year'),
    (v_velha, 'wa_' || fone || '@dz23.local', now(), fone, now(), now() - interval '1 year'),
    (v_papel, 'wa_' || f_papel || '@dz23.local', now(), f_papel, now(), now() - interval '1 year'),
    (v_dois, 'wa_' || f_dois || '@dz23.local', now(), f_dois, now(), now() - interval '1 year'),
    (v_email, 'cn-' || v_email || '@teste.invalid', now(), f_email, now(), now() - interval '1 year');
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor, origem)
  SELECT u.id, 'phone', private.brizu_cadastro_fone_da_conta(u.phone), 'whatsapp' FROM auth.users u WHERE u.id IN (v_velha, v_papel, v_dois, v_email);
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova CN', 'prova-cn-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova CN 2', 'prova-cn2-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_outra;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_papel, 'reception');
  INSERT INTO public.professionals (shop_id, name, commission_pct) VALUES (v_loja, 'Bia', 40) RETURNING id INTO v_pro;
  INSERT INTO public.professionals (shop_id, name, commission_pct) VALUES (v_outra, 'Lia', 40) RETURNING id INTO v_pro2;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 50, 30) RETURNING id INTO v_serv;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_outra, 'Corte', 50, 30) RETURNING id INTO v_serv2;
  -- prontos para receber pelo site
  UPDATE public.shops SET bookings_enabled = true, marketplace_visible = true, address = 'Rua A, 1', city = 'São Paulo' WHERE id IN (v_loja, v_outra);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, v_pro, v_serv), (v_outra, v_pro2, v_serv2);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT l, d, '08:00', '20:00', false FROM unnest(ARRAY[v_loja, v_outra]) l, generate_series(0, 6) d;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja, 'Ana Antiga', '11933347961', v_velha, now() - interval '20 days') RETURNING id INTO v_ficha;
  INSERT INTO public.clients (shop_id, name, phone, created_at) VALUES (v_outra, 'Ana sem conta', '11933347961', now() - interval '20 days') RETURNING id INTO v_solta;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, created_at)
  VALUES (v_loja, v_ficha, v_pro, v_serv, v_dia, v_dia + interval '30 minutes', 'confirmed', v_velha, now() - interval '10 days') RETURNING id INTO h_antes;
  SET LOCAL session_replication_role = origin;

  s_dela := pg_temp.sessao(v_velha, now() - interval '60 days', NULL);
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, visto_em, provado_em)
  VALUES (v_velha, private.brizu_hash_do_aparelho(dela), now() - interval '60 days', now() - interval '10 days', now() - interval '60 days');
  INSERT INTO private.brizu_sessoes_do_aparelho (session_id, user_id, segredo_hash) VALUES (s_dela::uuid, v_velha, private.brizu_hash_do_aparelho(dela));
  s_dele := pg_temp.sessao(v_velha, now() - interval '2 days', dele);
  PERFORM pg_temp.quer('o aparelho dele está a confirmar', pg_temp.como(v_velha, s_dele, 'SELECT public.brizu_meu_aparelho() ->> ''a_confirmar'''), 'true');

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, created_at)
  VALUES (v_loja, v_ficha, v_pro, v_serv, v_dia + interval '1 hour', v_dia + interval '90 minutes', 'pending', v_velha, now() - interval '1 day') RETURNING id INTO h_dele;
  INSERT INTO public.customer_payments (shop_id, client_id, appointment_id, amount_cents, method, status, provider)
  VALUES (v_loja, v_ficha, h_dele, 2000, 'CARD', 'PAID', 'STRIPE'), (v_loja, v_ficha, h_antes, 3000, 'CARD', 'PAID', 'STRIPE');
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents) VALUES (v_loja, v_ficha, 70, 900);
  -- o endereço dele já existia no navegador, de outra conta: a data de criação não serve
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth, created_at, last_seen_at) VALUES
    (v_velha, 'https://push.teste.invalid/dela', 'p', 'a', now() - interval '60 days', now() - interval '10 days'),
    (v_velha, 'https://push.teste.invalid/dele', 'p', 'a', now() - interval '90 days', now() - interval '1 day'),
    (v_dois, 'https://push.teste.invalid/dois', 'p', 'a', now() - interval '60 days', now() - interval '1 hour');
  INSERT INTO public.sofia_threads (user_id, title, persona, created_at) VALUES
    (v_velha, 'de antes', 'client', now() - interval '10 days'), (v_velha, 'dele', 'client', now() - interval '1 day');
  INSERT INTO public.shop_reviews (shop_id, user_id, author_name, rating, created_at) VALUES
    (v_loja, v_velha, 'Ana', 5, now() - interval '10 days'), (v_outra, v_velha, 'Bruno', 4, now() - interval '1 day');
  SET LOCAL session_replication_role = origin;

  -- ── quem não pode
  PERFORM pg_temp.quer('ATAQUE: pela API', pg_temp.como(v_velha, s_dele, format('SELECT public.brizu_comecar_conta_nova(%L, %L, %L)::text', v_velha, s_dele, fone)), 'ERRO permission denied%');
  PERFORM pg_temp.quer('ATAQUE: aparelho confirmado tira o próprio número por aqui', public.brizu_comecar_conta_nova(v_velha, s_dela::uuid, fone) ->> 'situacao', 'nao_se_aplica');
  PERFORM pg_temp.quer('ATAQUE: sessão inventada', public.brizu_comecar_conta_nova(v_velha, gen_random_uuid(), fone) ->> 'situacao', 'nao_se_aplica');
  PERFORM pg_temp.quer('ATAQUE: sessão de outra conta', public.brizu_comecar_conta_nova(v_dois, s_dele::uuid, f_dois) ->> 'situacao', 'nao_se_aplica');
  PERFORM pg_temp.quer('sessão nula', public.brizu_comecar_conta_nova(v_velha, NULL, fone) ->> 'situacao', 'nao_se_aplica');
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, provado_em) VALUES (v_papel, private.brizu_hash_do_aparelho(dela), now(), now());
  s_papel := pg_temp.sessao(v_papel, now() - interval '1 hour', dele);
  PERFORM pg_temp.quer('ATAQUE: conta de quem trabalha num estabelecimento', public.brizu_comecar_conta_nova(v_papel, s_papel::uuid, fone) ->> 'situacao', 'nao_se_aplica');
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, provado_em) VALUES (v_email, private.brizu_hash_do_aparelho(dela), now(), now());
  PERFORM pg_temp.quer('ATAQUE: conta de e-mail e senha perde o número',
    public.brizu_comecar_conta_nova(v_email, pg_temp.sessao(v_email, now() - interval '1 hour', dele)::uuid, f_email) ->> 'situacao', 'nao_se_aplica');

  -- ── conferir não muda nada
  v_j := public.brizu_comecar_conta_nova(v_velha, s_dele::uuid);
  IF v_j IS DISTINCT FROM jsonb_build_object('situacao', 'pode', 'telefone', fone, 'horarios', 'vao') THEN RAISE EXCEPTION 'conferência: %', v_j; END IF;
  PERFORM pg_temp.quer('ATAQUE: o código provou outro número', public.brizu_comecar_conta_nova(v_velha, s_dele::uuid, f_dois) ->> 'situacao', 'nao_se_aplica');
  IF (SELECT phone FROM auth.users WHERE id = v_velha) IS DISTINCT FROM fone THEN RAISE EXCEPTION 'conferir tirou o número'; END IF;

  -- ── começar
  v_j := public.brizu_comecar_conta_nova(v_velha, s_dele::uuid, fone);
  IF v_j IS DISTINCT FROM jsonb_build_object('situacao', 'solto', 'telefone', fone, 'horarios', 'vao') THEN RAISE EXCEPTION 'começar: %', v_j; END IF;
  PERFORM pg_temp.quer('ATAQUE: o aparelho que saiu ainda recebe os avisos da conta',
    (SELECT string_agg(p.endpoint, ',') FROM public.push_subscriptions p WHERE p.user_id = v_velha), 'https://push.teste.invalid/dela');
  PERFORM pg_temp.quer('segundo clique', public.brizu_comecar_conta_nova(v_velha, s_dele::uuid, fone) ->> 'situacao', 'nao_se_aplica');
  IF EXISTS (SELECT 1 FROM auth.sessions WHERE id = s_dele::uuid) OR NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = s_dela::uuid)
     OR (SELECT count(*) FROM private.brizu_aparelhos WHERE user_id = v_velha) <> 1 THEN
    RAISE EXCEPTION 'saiu o aparelho errado da conta antiga';
  END IF;
  v_nova := pg_temp.entra(fone);
  IF v_nova = v_velha THEN RAISE EXCEPTION 'ATAQUE: a conta nova é a antiga'; END IF;
  s_nova := pg_temp.sessao(v_nova, now(), dele);
  PERFORM pg_temp.quer('a conta nova não espera confirmação', pg_temp.como(v_nova, s_nova, 'SELECT public.brizu_meu_aparelho() ->> ''a_confirmar'''), 'false');

  -- ── o que foi e o que ficou
  IF (SELECT agendado_por FROM public.appointments WHERE id = h_dele) <> v_nova OR (SELECT agendado_por FROM public.appointments WHERE id = h_antes) <> v_velha THEN
    RAISE EXCEPTION 'foi o horário errado';
  END IF;
  PERFORM pg_temp.quer('horários que a conta nova lê', pg_temp.como(v_nova, s_nova, 'SELECT string_agg(id::text, '','') FROM public.appointments'), h_dele::text);
  PERFORM pg_temp.quer('ATAQUE: a conta nova lê fichas', pg_temp.como(v_nova, s_nova, 'SELECT count(*)::text FROM public.clients'), '0');
  PERFORM pg_temp.quer('sinais que a conta nova comprova', (SELECT pg_temp.como(v_nova, s_nova, format('SELECT string_agg(x::text, '','') FROM public.brizu_agendamentos_com_comprovante(ARRAY[%L, %L]::uuid[]) x', h_dele, h_antes))), '%' || h_dele || '%');
  IF pg_temp.como(v_nova, s_nova, format('SELECT string_agg(x::text, '','') FROM public.brizu_agendamentos_com_comprovante(ARRAY[%L, %L]::uuid[]) x', h_dele, h_antes)) LIKE '%' || h_antes || '%' THEN
    RAISE EXCEPTION 'ATAQUE: a conta nova vê o sinal de antes';
  END IF;
  PERFORM pg_temp.quer('ATAQUE: a conta nova lê pontos', pg_temp.como(v_nova, s_nova, 'SELECT count(*)::text FROM public.loyalty_accounts'), '0');
  IF (SELECT array_agg(DISTINCT client_id) FROM public.customer_payments WHERE appointment_id IN (h_dele, h_antes)) IS DISTINCT FROM ARRAY[v_ficha]
     OR (SELECT row(points::int, cashback_cents::int) FROM public.loyalty_accounts WHERE client_id = v_ficha) IS DISTINCT FROM row(70, 900) THEN
    RAISE EXCEPTION 'pagamento, crédito ou pontos mudaram de dono';
  END IF;
  PERFORM pg_temp.quer('conversas da conta nova', (SELECT string_agg(title, ',') FROM public.sofia_threads WHERE user_id = v_nova), 'dele');
  PERFORM pg_temp.quer('avaliações da conta nova', (SELECT string_agg(author_name, ',') FROM public.shop_reviews WHERE user_id = v_nova), 'Bruno');
  PERFORM pg_temp.quer('horários que a conta antiga lê', pg_temp.como(v_velha, s_dela, 'SELECT string_agg(id::text, '','') FROM public.appointments'), h_antes::text);
  PERFORM pg_temp.quer('ATAQUE: a conta antiga cancela o horário que foi', pg_temp.como(v_velha, s_dela, format('SELECT public.cancel_appointment(%L, %L)::text', h_dele, 'x')), '(f,forbidden)');
  PERFORM pg_temp.quer('ATAQUE: a conta antiga remarca o horário que foi', pg_temp.como(v_velha, s_dela, format('SELECT public.reschedule_appointment_authorized(%L, %L)::text', h_dele, v_dia + interval '5 hours')), '(f,not_authorized)');
  IF public.exportar_dados_do_titular(v_velha, NULL, NULL)::text LIKE '%' || h_dele || '%' THEN RAISE EXCEPTION 'ATAQUE: o horário que foi sai nos dados da conta antiga'; END IF;
  PERFORM pg_temp.quer('a ficha da conta antiga', pg_temp.como(v_velha, s_dela, 'SELECT string_agg(name, '','') FROM public.clients'), 'Ana Antiga');
  PERFORM pg_temp.quer('a conta antiga sabe', pg_temp.como(v_velha, s_dela, 'SELECT public.brizu_situacao_do_numero()::text'), '%"sem_porta": true%');
  IF public.brizu_conta_ficou_sem_porta(v_velha) IS NOT TRUE THEN RAISE EXCEPTION 'a conta antiga não consegue pôr e-mail'; END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_mudancas_de_conta WHERE conta_antiga = v_velha) THEN RAISE EXCEPTION 'a mudança ficou guardada'; END IF;
  PERFORM pg_temp.quer('a conta nova cancela o que marcou', pg_temp.como(v_nova, s_nova, format('SELECT public.cancel_appointment(%L, %L)::text', h_dele, 'não vou')), '(t,)');
  PERFORM pg_temp.quer('cancelado', (SELECT status::text FROM public.appointments WHERE id = h_dele), 'canceled');
  PERFORM pg_temp.quer('ATAQUE: a conta nova cancela o de antes', pg_temp.como(v_nova, s_nova, format('SELECT public.cancel_appointment(%L, %L)::text', h_antes, 'x')), '(f,forbidden)');

  -- ── marcar onde a ficha antiga tem o número
  -- cada bloco se desfaz no fim: o próximo parte da mesma situação
  FOREACH v_x IN ARRAY ARRAY[NULL, v_dois] LOOP
    BEGIN
      SELECT * INTO r FROM pg_temp.marca(v_loja, v_pro, v_serv, v_dia + interval '3 hours', fone, v_x);
      IF r.ok IS NOT TRUE OR r.erro IS NOT NULL THEN RAISE EXCEPTION 'ATAQUE: a resposta diz que o número é de cliente: %', r; END IF;
      IF (SELECT row(telefone_em_conciliacao, auth_user_id, user_id) FROM public.clients WHERE id = r.ficha) IS DISTINCT FROM row(true, NULL::uuid, NULL::uuid)
         OR (SELECT telefone_em_conciliacao FROM public.clients WHERE id = v_ficha) THEN
        RAISE EXCEPTION 'ATAQUE: quem não provou o número não caiu na ficha a conferir, ou mexeu na antiga (conta %)', v_x;
      END IF;
      -- com a ficha a conferir já ali, quem provou o número ainda ganha a sua
      SELECT * INTO r FROM pg_temp.marca(v_loja, v_pro, v_serv, v_dia + interval '4 hours', fone, v_nova);
      IF r.ok IS NOT TRUE OR (SELECT row(telefone_em_conciliacao, auth_user_id) FROM public.clients WHERE id = r.ficha) IS DISTINCT FROM row(false, v_nova) THEN
        RAISE EXCEPTION 'a ficha a conferir tirou a da conta nova: %', r;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
  END LOOP;
  -- no número há também a ficha de mais alguém, que não é o dono anterior: a equipe confere
  BEGIN
    INSERT INTO public.clients (shop_id, name, phone, auth_user_id, telefone_em_conciliacao)
    VALUES (v_loja, 'Outra Pessoa', '11933347961', v_papel, true) RETURNING id INTO v_x;
    SELECT * INTO r FROM pg_temp.marca(v_loja, v_pro, v_serv, v_dia + interval '3 hours', fone, v_nova);
    IF r.ok IS NOT TRUE OR r.ficha IN (v_ficha, v_x)
       OR (SELECT row(telefone_em_conciliacao, auth_user_id, user_id) FROM public.clients WHERE id = r.ficha) IS DISTINCT FROM row(true, NULL::uuid, NULL::uuid) THEN
      RAISE EXCEPTION 'com a ficha de mais alguém, o horário não foi para a ficha a conferir: %', r;
    END IF;
    IF (SELECT array_agg(k.titular_id) FROM public.clientes_telefone_conciliacao k WHERE k.shop_id = v_loja AND k.resolvido_em IS NULL AND k.client_ids @> ARRAY[r.ficha])
       IS DISTINCT FROM ARRAY[v_x] THEN
      RAISE EXCEPTION 'a equipe recebeu para conferir a pessoa errada';
    END IF;
    IF (SELECT agendado_por FROM public.appointments WHERE id = r.horario) IS DISTINCT FROM v_nova OR (SELECT telefone_em_conciliacao FROM public.clients WHERE id = v_ficha) THEN
      RAISE EXCEPTION 'a conta nova perdeu o horário, ou a ficha antiga mudou';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
  END;
  -- quem foi bloqueado faria o mesmo caminho para se desbloquear
  BEGIN
    INSERT INTO private.brizu_bloqueio_da_ficha (client_id, motivo, vale_ate) VALUES (v_ficha, 'conduta', now() + interval '1 day');
    SELECT * INTO r FROM pg_temp.marca(v_loja, v_pro, v_serv, v_dia + interval '3 hours', fone, v_nova);
    PERFORM pg_temp.quer('ATAQUE: conta nova para fugir do bloqueio', r.erro, 'numero_bloqueado');
    UPDATE public.clients SET phone = '11933347969' WHERE id = v_ficha;
    SELECT * INTO r FROM pg_temp.marca(v_loja, v_pro, v_serv, v_dia + interval '3 hours', fone, v_nova);
    IF r.ok IS NOT TRUE THEN RAISE EXCEPTION 'corrigido o telefone da ficha antiga, o número continua bloqueado: %', r; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
  END;
  SELECT * INTO r FROM pg_temp.marca(v_loja, v_pro, v_serv, v_dia + interval '3 hours', fone, v_nova);
  IF r.ok IS NOT TRUE OR r.ficha = v_ficha OR (SELECT auth_user_id FROM public.clients WHERE id = r.ficha) IS DISTINCT FROM v_nova THEN
    RAISE EXCEPTION 'a conta nova não marcou em ficha própria: %', r;
  END IF;
  IF (SELECT row(auth_user_id, phone, telefone_em_conciliacao) FROM public.clients WHERE id = v_ficha) IS DISTINCT FROM row(v_velha, '11933347961'::text, true) THEN
    RAISE EXCEPTION 'a ficha antiga mudou mais que a marca';
  END IF;
  SET CONSTRAINTS ALL IMMEDIATE;
  SELECT count(*) INTO v_n FROM public.clientes_telefone_conciliacao k WHERE k.shop_id = v_loja AND k.resolvido_em IS NULL AND k.client_ids @> ARRAY[v_ficha, r.ficha];
  IF v_n <> 1 THEN RAISE EXCEPTION 'a equipe não recebeu o grupo para conferir: %', v_n; END IF;
  v_x := r.ficha;
  SELECT * INTO r FROM pg_temp.marca(v_loja, v_pro, v_serv, v_dia + interval '4 hours', fone, v_nova);
  IF r.ok IS NOT TRUE OR r.ficha <> v_x THEN RAISE EXCEPTION 'segundo horário em outra ficha: %', r; END IF;
  -- a ficha sem conta, do mesmo dono anterior, também não é usada
  SELECT * INTO r FROM pg_temp.marca(v_outra, v_pro2, v_serv2, v_dia + interval '3 hours', fone, v_nova);
  IF r.ok IS NOT TRUE OR r.ficha = v_solta THEN RAISE EXCEPTION 'ATAQUE: o horário caiu na ficha de quem usava o número: %', r; END IF;
  IF public.brizu_numero_recebe(v_loja, fone) THEN RAISE EXCEPTION 'mensagem automática liberada antes de a equipe corrigir a ficha'; END IF;
  -- a equipe corrige a ficha antiga: o grupo fecha e o número volta a receber
  UPDATE public.clients SET phone = '11933347969' WHERE id = v_ficha;
  SET CONSTRAINTS ALL IMMEDIATE;
  IF EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao k WHERE k.shop_id = v_loja AND k.resolvido_em IS NULL)
     OR (SELECT telefone_em_conciliacao FROM public.clients WHERE id = v_ficha) OR NOT public.brizu_numero_recebe(v_loja, fone) THEN
    RAISE EXCEPTION 'corrigido o telefone, o grupo não fechou';
  END IF;

  -- ── dois aparelhos em uso: ninguém sabe de quem é o horário, e ele fica
  INSERT INTO private.brizu_aparelhos (user_id, segredo_hash, estreia, visto_em, provado_em)
  VALUES (v_dois, private.brizu_hash_do_aparelho(dela), now() - interval '60 days', now(), now() - interval '60 days');
  s_dele := pg_temp.sessao(v_dois, now() - interval '2 days', dele);
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Caio', '11933347963', v_dois) RETURNING id INTO v_ficha;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, created_at)
  VALUES (v_loja, v_ficha, v_pro, v_serv, v_dia + interval '6 hours', v_dia + interval '390 minutes', 'pending', v_dois, now() - interval '1 day') RETURNING id INTO h_dele;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.quer('com outro aparelho em uso, os horários ficam', public.brizu_comecar_conta_nova(v_dois, s_dele::uuid) ->> 'horarios', 'ficam');
  -- terceira troca no mês
  INSERT INTO private.brizu_numeros_soltos (user_id, telefone, motivo) VALUES (v_dois, f_dois, 'nao_fui_eu'), (v_dois, f_dois, 'email_nao_e_meu');
  PERFORM pg_temp.quer('ATAQUE: terceira troca em 30 dias', public.brizu_comecar_conta_nova(v_dois, s_dele::uuid, f_dois) ->> 'situacao', 'limite');
  DELETE FROM private.brizu_numeros_soltos WHERE user_id = v_dois AND motivo = 'nao_fui_eu';
  v_j := public.brizu_comecar_conta_nova(v_dois, s_dele::uuid, f_dois);
  PERFORM pg_temp.quer('segunda troca', v_j ->> 'situacao', 'solto');
  PERFORM pg_temp.quer('o outro aparelho perde a inscrição, mas recebe o recado', v_j #>> '{avisar,0,endpoint}', 'https://push.teste.invalid/dois');
  IF EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = v_dois) THEN RAISE EXCEPTION 'a inscrição ficou'; END IF;
  v_x := pg_temp.entra(f_dois);
  IF (SELECT agendado_por FROM public.appointments WHERE id = h_dele) <> v_dois THEN RAISE EXCEPTION 'ATAQUE: levou horário que pode ser de outra pessoa'; END IF;

  -- mudança parada há mais de um dia não passa a quem entrar depois
  INSERT INTO private.brizu_mudancas_de_conta (conta_antiga, telefone, desde, ate) VALUES (v_dois, f_dois, now() - interval '3 days', now() - interval '25 hours');
  UPDATE public.appointments SET created_at = now() - interval '2 days' WHERE id = h_dele;
  PERFORM pg_temp.entra(f_dois);
  IF (SELECT agendado_por FROM public.appointments WHERE id = h_dele) <> v_dois THEN RAISE EXCEPTION 'ATAQUE: mudança vencida valeu'; END IF;
  PERFORM private.brizu_descartar_vencidos(1000);
  IF EXISTS (SELECT 1 FROM private.brizu_mudancas_de_conta) THEN RAISE EXCEPTION 'a mudança vencida não foi descartada'; END IF;
END $$;
ROLLBACK;
