-- O que a conta só de WhatsApp ainda mostraria num aparelho que ela não conhece (20261124003496).
--
-- Prova, com o papel do cliente e a sessão no token, como pela API:
--   * o ATAQUE: quem herdou o número não lê nome, foto, estabelecimentos, serviços, profissionais, comprovante, recibo, política de cancelamento,
--     consentimentos, confirmações, conversas, avaliações, clube, pacotes, pontos nem novidades de antes, e não muda o perfil, os avisos nem os consentimentos;
--   * o que ele cria depois da entrada, ele vê;
--   * "baixar meus dados" leva só isso, com limite próprio; o aparelho provado leva o arquivo inteiro;
--   * o aparelho dela, a conta com e-mail e a equipe continuam iguais;
--   * INVENTÁRIO: função ou política nova que leia pela conta de quem chama, sem o corte, reprova aqui.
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
-- cada leitura, com o nome dela: assim o erro diz qual vazou
CREATE FUNCTION pg_temp.leituras(_horario uuid) RETURNS TABLE (nome text, sql text) LANGUAGE sql AS $f$
  VALUES ('perfil', 'SELECT count(*)::text FROM public.profiles WHERE id = auth.uid()'),
         ('estabelecimentos', 'SELECT count(*)::text FROM public.client_booked_shops'),
         ('serviços', 'SELECT count(*)::text FROM public.client_booked_services'),
         ('profissionais', 'SELECT count(*)::text FROM public.client_booked_professionals'),
         ('contato das lojas', 'SELECT count(*)::text FROM public.brizu_contato_das_minhas_lojas()'),
         ('já foi atendida ali', format('SELECT public.caller_was_served_by_shop(%L)::int::text', (SELECT shop_id FROM public.appointments WHERE id = _horario))),
         ('fichas', 'SELECT count(*)::text FROM public.brizu_minhas_fichas()'),
         ('confirmações', 'SELECT jsonb_array_length(public.brizu_minhas_confirmacoes())::text'),
         ('consentimentos', 'SELECT count(*)::text FROM public.brizu_meus_consentimentos()'),
         ('comprovante', format('SELECT (public.brizu_comprovante_do_sinal(%L) IS NOT NULL)::int::text', _horario)),
         ('lista de comprovantes', format('SELECT cardinality(public.brizu_agendamentos_com_comprovante(ARRAY[%L]::uuid[]))::text', _horario)),
         ('recibo', format('SELECT (public.brizu_meu_recibo(%L) IS NOT NULL)::int::text', _horario)),
         ('lista de recibos', format('SELECT cardinality(public.brizu_meus_recibos(ARRAY[%L]::uuid[]))::text', _horario)),
         ('política de cancelamento', format('SELECT count(*)::text FROM public.politica_de_cancelamento_do_agendamento(%L)', _horario)),
         ('conversas', 'SELECT count(*)::text FROM public.sofia_threads'),
         ('mensagens', 'SELECT count(*)::text FROM public.sofia_messages'),
         ('avaliações', 'SELECT count(*)::text FROM public.shop_reviews WHERE user_id = auth.uid()'),
         ('clubes', 'SELECT jsonb_array_length(public.brizu_meus_clubes())::text'),
         ('pacotes', 'SELECT count(*)::text FROM public.brizu_meus_pacotes()'),
         ('saldo de pontos', 'SELECT count(*)::text FROM public.loyalty_accounts'),
         ('movimento dos pontos', 'SELECT count(*)::text FROM public.loyalty_transactions'),
         ('novidades do estabelecimento', 'SELECT count(*)::text FROM public.shop_news')
$f$;

DO $$
DECLARE
  v_wa constant uuid := gen_random_uuid(); v_dona constant uuid := gen_random_uuid(); v_mail constant uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid; v_pro uuid; v_serv uuid; v_ficha uuid; v_ficha2 uuid; v_ficha_mail uuid; v_hora uuid; v_hora_mail uuid; v_novo uuid;
  s_dela constant uuid := gen_random_uuid(); s_dele constant uuid := gen_random_uuid();
  v_t uuid; r record; v_j jsonb; v_x text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, created_at) VALUES
    (v_wa, 'wa_5511933347911@dz23.local', now(), '5511933347911', now(), now() - interval '1 year'),
    (v_dona, 'dona-3496@teste.invalid', now(), NULL, NULL, now() - interval '1 year'),
    (v_mail, 'mail-3496@teste.invalid', now(), '5511933347912', now(), now() - interval '1 year');
  INSERT INTO public.profiles (id, full_name) VALUES (v_wa, 'NOME ANTIGO'), (v_mail, 'NOME MAIL'), (v_dona, 'NOME DONA')
    ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone) VALUES
    (ARRAY['barbearia'], v_dona, 'LOJA ANTIGA', 'prova-lac-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone) VALUES
    (ARRAY['barbearia'], v_dona, 'LOJA NOVA', 'prova-lac2-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner'), (v_loja2, v_dona, 'owner') ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'P', true) RETURNING id INTO v_pro;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja, 'ANTIGA', '11933347911', v_wa, now() - interval '200 days') RETURNING id INTO v_ficha;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja, 'MAIL', '11933347912', v_mail, now() - interval '200 days') RETURNING id INTO v_ficha_mail;
  DELETE FROM private.brizu_ficha_ligada WHERE client_id IN (v_ficha, v_ficha_mail);
  INSERT INTO private.brizu_ficha_ligada (client_id, user_id, ligada_em, so_telefone, confirmada_em) VALUES
    (v_ficha, v_wa, now() - interval '200 days', true, now() - interval '199 days'), (v_ficha_mail, v_mail, now() - interval '200 days', true, now() - interval '199 days');
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, atendido_nome, created_at)
  VALUES (v_loja, v_ficha, v_pro, v_serv, now() + interval '3 days', now() + interval '3 days 1 hour', 'confirmed', v_wa, 'ELA MARCOU', now() - interval '2 days') RETURNING id INTO v_hora;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, atendido_nome, created_at)
  VALUES (v_loja, v_ficha_mail, v_pro, v_serv, now() + interval '5 days', now() + interval '5 days 1 hour', 'confirmed', v_mail, 'MAIL', now() - interval '2 days') RETURNING id INTO v_hora_mail;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, created_at) VALUES
    (v_loja, v_ficha, v_pro, v_serv, now() - interval '30 hours', now() - interval '29 hours', 'completed', v_wa, now() - interval '2 days'),
    (v_loja, v_ficha_mail, v_pro, v_serv, now() - interval '27 hours', now() - interval '26 hours', 'completed', v_mail, now() - interval '2 days');
  INSERT INTO public.customer_payments (shop_id, client_id, appointment_id, provider, method, status, amount_cents, created_at, paid_at)
  SELECT v_loja, c, a, 'STRIPE', 'CARD', 'PAID', 5000, now() - interval '2 days', now() - interval '2 days' FROM (VALUES (v_ficha, v_hora), (v_ficha_mail, v_hora_mail)) x (c, a);
  INSERT INTO public.comandas (shop_id, appointment_id, client_id, professional_id, status, payment_method, total_cents, closed_at)
  SELECT v_loja, a, c, v_pro, 'closed', 'pix', 8000, now() - interval '1 day' FROM (VALUES (v_ficha, v_hora), (v_ficha_mail, v_hora_mail)) x (c, a);
  INSERT INTO public.subscriptions (shop_id, client_id, plan_name, price, price_cents, ancora, started_at, created_at)
  SELECT v_loja, c, 'CLUBE ANTIGO', 90, 9000, current_date - 60, now() - interval '60 days', now() - interval '60 days' FROM unnest(ARRAY[v_ficha, v_ficha_mail]) c;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, purchased_at, created_at)
  SELECT v_loja, c, gen_random_uuid(), 5, now() - interval '60 days', now() - interval '60 days' FROM unnest(ARRAY[v_ficha, v_ficha_mail]) c;
  INSERT INTO public.loyalty_accounts (shop_id, client_id) SELECT v_loja, c FROM unnest(ARRAY[v_ficha, v_ficha_mail]) c;
  INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, created_at)
  SELECT v_loja, c, 'earn_points', 50, now() - interval '60 days' FROM unnest(ARRAY[v_ficha, v_ficha_mail]) c;
  INSERT INTO public.shop_news (shop_id, title) VALUES (v_loja, 'NOVIDADE');
  FOREACH v_t IN ARRAY ARRAY[v_wa, v_mail] LOOP
    WITH t AS (INSERT INTO public.sofia_threads (user_id, shop_id, title, created_at) VALUES (v_t, v_loja, 'CONVERSA ANTIGA', now() - interval '2 days') RETURNING id)
    INSERT INTO public.sofia_messages (thread_id, role, parts, created_at) SELECT id, 'user', '[{"type":"text","text":"SEGREDO ANTIGO"}]', now() - interval '2 days' FROM t;
    INSERT INTO public.shop_reviews (shop_id, user_id, author_name, rating, comment, created_at) VALUES (v_loja, v_t, 'NOME ANTIGO', 5, 'OPINIAO ANTIGA', now() - interval '2 days');
  END LOOP;
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES
    (s_dela, v_wa, now() - interval '1 year', now(), 'aal1'), (s_dele, v_wa, now() - interval '1 hour', now(), 'aal1');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_wa, s_dela::text, format('SELECT public.brizu_reconhecer_aparelho(%L)::text', repeat('a', 64)));
  PERFORM pg_temp.como(v_wa, s_dele::text, format('SELECT public.brizu_reconhecer_aparelho(%L)::text', repeat('b', 64)));

  -- ── cada leitura: nada para quem herdou, tudo para ela, e a conta com e-mail não muda
  FOR r IN SELECT * FROM pg_temp.leituras(v_hora) LOOP
    PERFORM pg_temp.quer('ATAQUE: ' || r.nome, pg_temp.como(v_wa, s_dele::text, r.sql), '0');
    PERFORM pg_temp.quer('ATAQUE sem sessão: ' || r.nome, pg_temp.como(v_wa, NULL, r.sql), '0');
    PERFORM pg_temp.quer('ela: ' || r.nome, pg_temp.como(v_wa, s_dela::text, r.sql), '1');
  END LOOP;
  FOR r IN SELECT * FROM pg_temp.leituras(v_hora_mail) LOOP
    PERFORM pg_temp.quer('com e-mail: ' || r.nome, pg_temp.como(v_mail, NULL, r.sql), '1');
  END LOOP;

  -- ── cupom no horário (20261124003626): o aparelho a confirmar não mexe no horário dela; ela passa pela permissão (o horário já tem comanda)
  PERFORM pg_temp.quer('ATAQUE: cupom', pg_temp.como(v_wa, s_dele::text, format('SELECT reason FROM public.brizu_resgatar_cupom_no_agendamento(%L, %L)', v_hora, 'NAO-EXISTE')), 'ERRO forbidden');
  PERFORM pg_temp.quer('ela: cupom', pg_temp.como(v_wa, s_dela::text, format('SELECT reason FROM public.brizu_resgatar_cupom_no_agendamento(%L, %L)', v_hora, 'NAO-EXISTE')), 'ja_tem_comanda');

  -- ── função nova de cliente sem o corte da sessão dá erro aqui. As três de fora: as duas posses, que não devolvem nada, e o gatilho da ficha
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname) INTO v_x FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.prosrc ~* '(agendado_por|auth_user_id)\s*=\s*\(?\s*(select\s+)?auth\.uid|auth\.uid\(\)\s*\)?\s*(=|in)\s*\(?[a-z_.]*(agendado_por|auth_user_id)'
     AND p.prosrc !~ 'brizu_sessao_ve|brizu_ficha_mostra|brizu_horario_mostra'
     AND p.proname NOT IN ('eh_agendamento_do_usuario', 'eh_cliente_do_usuario', 'clients_self_update_guard');
  IF v_x IS NOT NULL THEN RAISE EXCEPTION 'leitura de cliente sem o corte da sessão: %', v_x; END IF;

  -- ── e nada muda pela mão dele
  PERFORM pg_temp.como(v_wa, s_dele::text, 'WITH u AS (UPDATE public.profiles SET full_name = ''TROCADO'' WHERE id = auth.uid() RETURNING 1) SELECT count(*)::text FROM u');
  PERFORM pg_temp.como(v_wa, s_dele::text, 'WITH u AS (DELETE FROM public.sofia_threads RETURNING 1) SELECT count(*)::text FROM u');
  PERFORM pg_temp.como(v_wa, s_dele::text, 'WITH u AS (DELETE FROM public.shop_reviews WHERE user_id = auth.uid() RETURNING 1) SELECT count(*)::text FROM u');
  IF (SELECT full_name FROM public.profiles WHERE id = v_wa) <> 'NOME ANTIGO' OR NOT EXISTS (SELECT 1 FROM public.sofia_threads WHERE user_id = v_wa)
     OR NOT EXISTS (SELECT 1 FROM public.shop_reviews WHERE user_id = v_wa) THEN
    RAISE EXCEPTION 'ATAQUE: mudou ou apagou o que é dela';
  END IF;
  PERFORM pg_temp.quer('ATAQUE: avisos da conta', pg_temp.como(v_wa, s_dele::text, 'SELECT public.brizu_definir_canal_de_aviso(''whatsapp'', ''nunca'')::text'), 'ERRO aparelho_a_confirmar');
  PERFORM pg_temp.quer('ela muda os avisos', pg_temp.como(v_wa, s_dela::text, 'SELECT public.brizu_definir_canal_de_aviso(''whatsapp'', ''nunca'')::text'), '{%');
  PERFORM pg_temp.como(v_wa, s_dele::text, format('SELECT public.brizu_definir_meu_consentimento(%L, false)::text', v_loja));
  IF EXISTS (SELECT 1 FROM public.client_consents WHERE client_id = v_ficha) THEN RAISE EXCEPTION 'ATAQUE: mudou o consentimento dela'; END IF;

  -- ── o que ele cria, ele vê: ficha nova noutro estabelecimento, e horário novo na ficha antiga
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at) VALUES (v_loja2, 'DELE', '11933347911', v_wa, now() - interval '20 minutes') RETURNING id INTO v_ficha2;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.quer('ficha nova', pg_temp.como(v_wa, s_dele::text, 'SELECT string_agg(shop_id::text, '','') FROM public.brizu_minhas_fichas()'), v_loja2::text);
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, agendado_por, atendido_nome, created_at)
  VALUES (v_loja, v_ficha, v_pro, v_serv, now() + interval '8 days', now() + interval '8 days 1 hour', 'confirmed', v_wa, 'DELE', now() - interval '10 minutes') RETURNING id INTO v_novo;
  INSERT INTO public.comandas (shop_id, appointment_id, client_id, professional_id, status, payment_method, total_cents, closed_at)
  VALUES (v_loja, v_novo, v_ficha, v_pro, 'closed', 'pix', 9000, now());
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.quer('marcou na ficha antiga', pg_temp.como(v_wa, s_dele::text, 'SELECT string_agg(name, '','') FROM public.client_booked_shops'), 'LOJA ANTIGA');
  PERFORM pg_temp.quer('política do horário dele', pg_temp.como(v_wa, s_dele::text, format('SELECT count(*)::text FROM public.politica_de_cancelamento_do_agendamento(%L)', v_novo)), '1');
  -- o cadastro da ficha antiga continua fechado, mesmo com horário novo nela
  PERFORM pg_temp.quer('ATAQUE: cadastro pela ficha reaberta', pg_temp.como(v_wa, s_dele::text, 'SELECT string_agg(name, '','') FROM public.clients'), 'DELE');
  PERFORM pg_temp.quer('ATAQUE: comprovante pela ficha reaberta', pg_temp.como(v_wa, s_dele::text, format('SELECT (public.brizu_comprovante_do_sinal(%L) IS NULL)::text', v_hora)), 'true');
  PERFORM pg_temp.quer('ATAQUE: recibo pela ficha reaberta', pg_temp.como(v_wa, s_dele::text, format('SELECT (public.brizu_meu_recibo(%L) IS NULL)::text', v_hora)), 'true');
  PERFORM pg_temp.quer('contato de onde ele marcou', pg_temp.como(v_wa, s_dele::text, 'SELECT count(*)::text FROM public.brizu_contato_das_minhas_lojas()'), '1');
  PERFORM pg_temp.quer('ATAQUE: atendida antes, com horário novo dele', pg_temp.como(v_wa, s_dele::text, format('SELECT public.caller_was_served_by_shop(%L)::text', v_loja)), 'false');
  PERFORM pg_temp.quer('recibo do horário dele', pg_temp.como(v_wa, s_dele::text, format('SELECT cardinality(public.brizu_meus_recibos(ARRAY[%L, %L]::uuid[]))::text', v_hora, v_novo)), '1');

  -- o clube: o horário novo faz dele cliente da ficha outra vez, e mesmo assim o clube de antes não volta
  PERFORM pg_temp.quer('o horário novo reabre a ficha', pg_temp.como(v_wa, s_dele::text, format('SELECT public.eh_cliente_do_usuario(%L)::text', v_ficha)), 'true');
  PERFORM pg_temp.quer('ATAQUE: clube pela ficha reaberta', pg_temp.como(v_wa, s_dele::text, 'SELECT public.brizu_meus_clubes()::text'), '[]');
  FOR r IN SELECT * FROM pg_temp.leituras(v_hora) l WHERE l.nome IN ('pacotes', 'saldo de pontos', 'movimento dos pontos', 'novidades do estabelecimento') LOOP
    PERFORM pg_temp.quer('ATAQUE pela ficha reaberta: ' || r.nome, pg_temp.como(v_wa, s_dele::text, r.sql), '0');
    PERFORM pg_temp.quer('ela, com a ficha reaberta por ele: ' || r.nome, pg_temp.como(v_wa, s_dela::text, r.sql), '1');
  END LOOP;
  -- a tabela das assinaturas nem é lida pela API (20261124003144): o cliente só chega ao clube pela rotina
  PERFORM pg_temp.quer('tabela das assinaturas fechada', pg_temp.como(v_wa, s_dela::text, 'SELECT count(*)::text FROM public.subscriptions'), 'ERRO permission denied%');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.subscriptions (shop_id, client_id, plan_name, price, price_cents, ancora, started_at, created_at)
  VALUES (v_loja, v_ficha, 'CLUBE DELE', 90, 9000, current_date, now() - interval '5 minutes', now() - interval '5 minutes');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.quer('o clube que ele assinou', pg_temp.como(v_wa, s_dele::text, 'SELECT string_agg(x ->> ''plano'', '','') FROM jsonb_array_elements(public.brizu_meus_clubes()) x'), 'CLUBE DELE');
  PERFORM pg_temp.quer('ela vê os clubes da ficha', pg_temp.como(v_wa, s_dela::text, 'SELECT string_agg(x ->> ''plano'', '','' ORDER BY x ->> ''plano'') FROM jsonb_array_elements(public.brizu_meus_clubes()) x'), 'CLUBE ANTIGO,CLUBE DELE');
  -- a ficha ligada só pelo telefone, sem confirmação, também não mostra o clube de antes
  UPDATE private.brizu_ficha_ligada SET ligada_em = now() - interval '1 hour', confirmada_em = NULL WHERE client_id = v_ficha_mail;
  PERFORM pg_temp.quer('ATAQUE: clube pela ficha ligada só pelo telefone', pg_temp.como(v_mail, NULL, 'SELECT public.brizu_meus_clubes()::text'), '[]');
  UPDATE private.brizu_ficha_ligada SET ligada_em = now() - interval '200 days', confirmada_em = now() - interval '199 days' WHERE client_id = v_ficha_mail;

  -- ── baixar meus dados
  IF public.brizu_exportar_deste_aparelho(v_wa, s_dela::text) IS NOT NULL OR public.brizu_exportar_deste_aparelho(v_mail, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'quem vê tudo recebeu o arquivo parcial';
  END IF;
  v_j := public.brizu_exportar_deste_aparelho(v_wa, s_dele::text);
  v_x := v_j::text;
  IF v_x ~ 'NOME ANTIGO|ELA MARCOU|SEGREDO|OPINIAO' OR v_j #>> '{arquivo,agendamentos,0,atendido}' <> 'DELE' OR jsonb_array_length(v_j #> '{arquivo,agendamentos}') <> 1
     OR v_j #>> '{arquivo,sobre,parcial}' <> 'true' THEN
    RAISE EXCEPTION 'ATAQUE: o arquivo levou o que é dela, ou não levou o que é dele: %', v_x;
  END IF;
  -- sessão torta: nada de antes, e nada de erro que ajude
  IF jsonb_array_length(public.brizu_exportar_deste_aparelho(v_wa, 'x') #> '{arquivo,agendamentos}') <> 0 THEN RAISE EXCEPTION 'ATAQUE: sessão inventada exportou'; END IF;
  PERFORM public.brizu_exportar_deste_aparelho(v_wa, s_dele::text);
  IF public.brizu_exportar_deste_aparelho(v_wa, s_dele::text) ->> 'situacao' <> 'limite' THEN RAISE EXCEPTION 'exportou sem limite'; END IF;
  -- ela não perdeu nenhum dos pedidos dela
  IF public.exportar_dados_do_titular(v_wa, NULL, NULL) ->> 'situacao' <> 'ok' THEN RAISE EXCEPTION 'quem herdou gastou os pedidos dela'; END IF;

  -- ── a equipe lê a avaliação e o perfil próprio, como antes
  PERFORM pg_temp.quer('dona lê avaliações', pg_temp.como(v_dona, NULL, format('SELECT count(*)::text FROM public.shop_reviews WHERE shop_id = %L', v_loja)), '2');
  PERFORM pg_temp.quer('dona lê o próprio nome', pg_temp.como(v_dona, NULL, 'SELECT full_name FROM public.profiles WHERE id = auth.uid()'), 'NOME DONA');
  IF has_function_privilege('authenticated', 'public.brizu_exportar_deste_aparelho(uuid,text)', 'EXECUTE') THEN RAISE EXCEPTION 'exportação do aparelho aberta à API'; END IF;
END $$;

-- ── INVENTÁRIO ───────────────────────────────────────────────────────────────────────────
-- Toda função aberta a quem está logado que procura a ficha ou o horário PELA CONTA de quem chama tem de passar pelo corte.
-- Nova aqui: ponha o corte (public.brizu_ficha_mostra ou public.brizu_sessao_ve, com a data do que ela lê; ou public.brizu_horario_mostra, que usa a do horário), ou explique abaixo por que não
-- precisa. eh_cliente_do_usuario e brizu_ficha_desta_sessao sozinhas não são corte: voltam a ser verdadeiras quando quem herdou o número marca um horário na ficha.
DO $$
DECLARE
  v_faltam text;
  v_sem_corte constant text[] := ARRAY[
    'eh_agendamento_do_usuario',      -- só diz de quem é; quem lê e quem muda conferem a data
    'eh_cliente_do_usuario',          -- idem
    'cancel_appointment',             -- muda: o gatilho brizu_horario_de_antes_nao_muda recusa
    'reschedule_appointment_authorized', -- idem
    'brizu_confirmar_presenca_do_cliente', -- idem
    'book_appointment_customer',      -- marca horário novo; não devolve dado da ficha
    'caller_was_served_by_shop',      -- só diz se pode avaliar o estabelecimento que já escolheu
    'brizu_meus_canais_de_aviso',     -- canais da conta, sem estabelecimento nem horário
    'brizu_entrar_na_fila'            -- grava o pedido de quem chama e responde sim ou a recusa; não devolve dado da ficha
  ];
BEGIN
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname) INTO v_faltam
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
     AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
     AND p.prosrc ~* '(eh_cliente_do_usuario|brizu_ficha_desta_sessao)\s*\(|(auth_user_id|agendado_por)\s*(=|IN)\s*\(?\s*(\(\s*select\s+)?(auth\.uid\(\)|v_uid|_uid|_user_id)|(auth\.uid\(\)|v_uid|_uid)\s*(=|IN)\s*\(?\s*\w*\.?(auth_user_id|agendado_por)'
     AND p.prosrc !~ 'brizu_sessao_ve|brizu_ficha_mostra|brizu_horario_mostra'
     AND NOT p.proname = ANY (v_sem_corte);
  IF v_faltam IS NOT NULL THEN RAISE EXCEPTION 'INVENTÁRIO: leitura pela conta sem o corte do aparelho: %', v_faltam; END IF;

  SELECT string_agg(tablename || '.' || policyname, ', ') INTO v_faltam
    FROM pg_policies
   WHERE schemaname = 'public' AND cmd IN ('SELECT', 'ALL') AND permissive = 'PERMISSIVE' AND qual ~ 'auth_user_id|agendado_por|eh_cliente_do_usuario|brizu_ficha_desta_sessao'
     AND qual !~ 'brizu_sessao_ve|brizu_ficha_mostra'
     -- a subconsulta lê clients com a política de clients, que já tem o corte
     AND (tablename, policyname) NOT IN (('shop_news', 'customers read own shop news'), ('sofia_threads', 'sofia_threads_own_select'),
       -- o que o estabelecimento oferece a qualquer cliente dele: não é da pessoa, nem tem a data dela
       ('loyalty_rewards', 'loyalty_rewards_visible_in_tenant'), ('subscription_plans', 'subscription plans visible in tenant'));
  IF v_faltam IS NOT NULL THEN RAISE EXCEPTION 'INVENTÁRIO: política sem o corte do aparelho: %', v_faltam; END IF;
END $$;

SELECT 'ok: leituras do aparelho a confirmar' AS resultado;
ROLLBACK;
