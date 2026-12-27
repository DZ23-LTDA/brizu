-- Ficha a conferir (20261124003279): número parado há mais de 90 dias, sem conta que prove o dono, não entrega
-- o que era de antes; a mensagem e o agendamento novos não liberam nada; a sessão de pacote não é consumida; a
-- equipe confirma e tudo volta. Roda numa transação e DESFAZ tudo (ROLLBACK):  npm run test:db-local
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
    PERFORM set_config('request.jwt.claims', '', true);
    RETURN 'ERRO ' || SQLSTATE;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN r;
END $$;

CREATE FUNCTION pg_temp.confere(_nome text, _ficha uuid, _esperado boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF (private.brizu_ficha_a_conferir_desde(_ficha) IS NOT NULL) IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION '%: a conferir deveria ser %', _nome, _esperado;
  END IF;
END $$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_email constant uuid := gen_random_uuid();   -- conta com e-mail verdadeiro, ligada desde o começo
  v_wa constant uuid := gen_random_uuid();      -- conta só de telefone (entrada pelo WhatsApp)
  v_loja uuid; v_ficha uuid; v_nova uuid; v_frequente uuid; v_com_conta uuid; v_so_wa uuid; v_conversa uuid;
  v_r text;
  v_fone text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_dona, 'fc-' || v_dona || '@teste.invalid', now()),
    (v_email, 'fc-' || v_email || '@teste.invalid', now()),
    (v_wa, 'wa_11955550006@dz23.local', now());
  INSERT INTO public.shops (owner_id, name, slug, ramos)
  VALUES (v_dona, 'Estúdio FC', 'prova-fc-' || replace(v_dona::text, '-', ''), ARRAY['barbearia']) RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner') ON CONFLICT DO NOTHING;

  -- parada há 91 dias
  INSERT INTO public.clients (shop_id, name, phone, created_at)
  VALUES (v_loja, 'PARADA', '11955550001', now() - interval '91 days') RETURNING id INTO v_ficha;
  INSERT INTO public.clients (shop_id, name, phone, created_at)
  VALUES (v_loja, 'NOVA', '11955550002', now() - interval '10 days') RETURNING id INTO v_nova;
  -- antiga, mas com atividade a cada 60 dias
  INSERT INTO public.clients (shop_id, name, phone, created_at)
  VALUES (v_loja, 'FREQUENTE', '11955550003', now() - interval '130 days') RETURNING id INTO v_frequente;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, client_id)
  VALUES (v_loja, '5511955550003', 'x', v_frequente) RETURNING id INTO v_conversa;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status, created_at)
  VALUES (v_conversa, v_loja, 'inbound', 'oi', 'delivered', now() - interval '65 days');
  -- conta com e-mail verdadeiro que só usa o site: marca a cada 70 dias, e o número não dá sinal há 200 dias
  INSERT INTO public.clients (shop_id, name, phone, created_at, auth_user_id)
  VALUES (v_loja, 'COM-CONTA', '11955550004', now() - interval '200 days', v_email) RETURNING id INTO v_com_conta;
  INSERT INTO private.brizu_ficha_ligada (client_id, user_id, ligada_em, so_telefone)
  VALUES (v_com_conta, v_email, now() - interval '200 days', false);
  -- parada, com conta só de telefone: quem herda o número também entra nela
  INSERT INTO public.clients (shop_id, name, phone, created_at, auth_user_id)
  VALUES (v_loja, 'SO-WA', '11955550006', now() - interval '200 days', v_wa) RETURNING id INTO v_so_wa;
  INSERT INTO private.brizu_ficha_ligada (client_id, user_id, ligada_em, so_telefone)
  VALUES (v_so_wa, v_wa, now() - interval '200 days', false);
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, price,
                                   status, agendado_por, created_at)
  SELECT v_loja, v_com_conta, gen_random_uuid(), gen_random_uuid(), now() - d, now() - d + interval '1 hour', 50,
         'completed', v_email, now() - d
    FROM unnest(ARRAY[interval '140 days', interval '70 days', interval '1 day']) d;
  SET LOCAL session_replication_role = origin;

  -- o número já escrevia há 200 dias; a ficha foi aberta hoje: não há o que esconder nem o que conferir
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name)
  VALUES (v_loja, '5511955550007', 'x') RETURNING id INTO v_conversa;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status, created_at)
  VALUES (v_conversa, v_loja, 'inbound', 'oi', 'delivered', now() - interval '200 days');
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'DE HOJE', '11955550007') RETURNING id INTO v_ficha;
  PERFORM pg_temp.confere('ficha de hoje, número com mensagem antiga', v_ficha, false);
  -- o contrário: ficha antiga com conversa antiga segue "a conferir", e a mensagem de antes dela não a libera
  INSERT INTO public.clients (shop_id, name, phone, created_at)
  VALUES (v_loja, 'ANTIGA COM CONVERSA', '11955550008', now() - interval '200 days') RETURNING id INTO v_ficha;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, client_id)
  VALUES (v_loja, '5511955550008', 'x', v_ficha) RETURNING id INTO v_conversa;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status, created_at)
  VALUES (v_conversa, v_loja, 'inbound', 'oi', 'delivered', now() - interval '250 days'),
         (v_conversa, v_loja, 'inbound', 'oi', 'delivered', now() - interval '150 days');
  PERFORM pg_temp.confere('ficha antiga com conversa antiga', v_ficha, true);
  SELECT c.id INTO v_ficha FROM public.clients c WHERE c.shop_id = v_loja AND c.name = 'PARADA';

  PERFORM pg_temp.confere('parada há 91 dias', v_ficha, true);
  PERFORM pg_temp.confere('ficha nova', v_nova, false);
  PERFORM pg_temp.confere('atividade a cada 65 dias', v_frequente, false);
  -- o número trocou de dono: quem escreve agora não recebe o que é da conta, por mais que ela use o site
  PERFORM pg_temp.confere('conta com e-mail usando só o site', v_com_conta, true);
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name)
  VALUES (v_loja, '5511955550004', 'quem herdou') RETURNING id INTO v_conversa;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status)
  VALUES (v_conversa, v_loja, 'inbound', 'oi', 'delivered');
  PERFORM pg_temp.confere('o oi de quem herdou o número da conta', v_com_conta, true);
  -- no site e no app, com a conta aberta, nada muda: a conta segue lendo o que marcou
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_email, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF NOT EXISTS (SELECT 1 FROM public.appointments WHERE client_id = v_com_conta) THEN
    RAISE EXCEPTION 'a conta aberta no site deixou de ver o próprio horário';
  END IF;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  -- a equipe confirma
  INSERT INTO private.brizu_ficha_numero (client_id, confirmado_em, confirmado_por) VALUES (v_com_conta, now(), v_dona);
  PERFORM pg_temp.confere('conta confirmada pela equipe', v_com_conta, false);
  PERFORM pg_temp.confere('conta só de telefone', v_so_wa, true);
  PERFORM pg_temp.confere('ficha que não existe', gen_random_uuid(), true);

  -- o "oi" de agora não desliga a regra
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name, client_id)
  VALUES (v_loja, '5511955550001', 'x', v_ficha) RETURNING id INTO v_conversa;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status)
  VALUES (v_conversa, v_loja, 'inbound', 'oi', 'delivered');
  -- outra mensagem logo depois: a última atividade já não é a que veio depois da parada
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status, created_at)
  VALUES (v_conversa, v_loja, 'inbound', 'e ai', 'delivered', now() - interval '1 minute');
  PERFORM pg_temp.confere('depois do oi', v_ficha, true);

  IF NOT EXISTS (SELECT 1 FROM private.lgpd_decisao_por_tabela() d
                  WHERE d.tabela = 'private.brizu_ficha_numero' AND d.decisao = 'apagar') THEN
    RAISE EXCEPTION 'a anonimização não leva a tabela do número';
  END IF;

  -- só o servidor lê a regra; a equipe vê o aviso e quem é de fora não vê nada
  IF has_function_privilege('authenticated', 'public.brizu_fichas_a_conferir(uuid[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_numero_da_ficha(uuid)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'private.brizu_ficha_numero', 'SELECT') THEN
    RAISE EXCEPTION 'aberto para quem não deve';
  END IF;
  v_r := pg_temp.como(v_email, format('SELECT public.brizu_numero_da_ficha(%L)::text', v_ficha));
  IF v_r IS NOT NULL THEN RAISE EXCEPTION 'quem é de fora leu: %', v_r; END IF;
  v_r := pg_temp.como(v_email, format('SELECT count(*)::text FROM public.brizu_fichas_sem_nome_na_mensagem(ARRAY[%L, %L]::uuid[])', v_ficha, v_nova));
  -- para quem é de fora, tudo volta "sem nome": não revela qual está parada
  IF v_r <> '2' THEN RAISE EXCEPTION 'quem é de fora distinguiu: %', v_r; END IF;
  v_r := pg_temp.como(v_dona, format('SELECT string_agg(x::text, '','') FROM public.brizu_fichas_sem_nome_na_mensagem(ARRAY[%L, %L]::uuid[]) x', v_ficha, v_nova));
  IF v_r IS DISTINCT FROM v_ficha::text THEN RAISE EXCEPTION 'sem nome: %', v_r; END IF;
  v_r := pg_temp.como(v_email, format('SELECT public.brizu_confirmar_numero_da_ficha(%L)::text', v_ficha));
  IF v_r <> 'ERRO 42501' THEN RAISE EXCEPTION 'quem é de fora confirmou: %', v_r; END IF;

  -- a equipe confirma: libera e registra quem e quando; um oi depois não pede de novo
  v_r := pg_temp.como(v_dona, format('SELECT (public.brizu_confirmar_numero_da_ficha(%L)->>''a_conferir'')', v_ficha));
  IF v_r <> 'false' THEN RAISE EXCEPTION 'confirmar: %', v_r; END IF;
  PERFORM pg_temp.confere('confirmada', v_ficha, false);
  IF NOT EXISTS (SELECT 1 FROM private.brizu_ficha_numero
                  WHERE client_id = v_ficha AND confirmado_por = v_dona AND confirmado_em IS NOT NULL) THEN
    RAISE EXCEPTION 'sem registro de quem confirmou';
  END IF;

  -- trocar o telefone recomeça a conferência, mesmo sem histórico; outra escrita do mesmo número não
  UPDATE public.clients SET phone = '(11) 95555-0002' WHERE id = v_nova;
  PERFORM pg_temp.confere('mesmo número, outra escrita', v_nova, false);
  -- a própria conta trocando o seu número não abre conferência
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_email, 'role', 'authenticated')::text, true);
  UPDATE public.clients SET phone = '11955550014' WHERE id = v_com_conta;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.confere('a própria conta trocou', v_com_conta, false);
  UPDATE public.clients SET phone = '11955550013' WHERE id = v_nova;
  PERFORM pg_temp.confere('número trocado', v_nova, true);

  -- a reserva pela Sofia: marca, mas não consome a sessão de pacote da ficha a conferir
  DECLARE
    v_prof uuid; v_serv uuid; v_pac uuid; v_cp uuid; v_pk uuid; v_msg uuid; v_conf boolean; r record;
    v_dia constant timestamptz := ((date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '5 days 9 hours')
                                    AT TIME ZONE 'America/Sao_Paulo');
  BEGIN
    SET LOCAL session_replication_role = replica;
    UPDATE public.shops SET plan_status = 'active', bookings_enabled = true, timezone = 'America/Sao_Paulo'
     WHERE id = v_loja;
    INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'R', true) RETURNING id INTO v_prof;
    INSERT INTO public.services (shop_id, name, price, duration_minutes, active, public_visible)
    VALUES (v_loja, 'Barba', 50, 30, true, true) RETURNING id INTO v_serv;
    INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, v_prof, v_serv);
    INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
    SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
    INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids)
    VALUES (v_loja, 'Pacote de 4', 4, ARRAY[v_serv]) RETURNING id INTO v_pac;
    INSERT INTO public.clients (shop_id, name, phone, created_at)
    VALUES (v_loja, 'PACOTE', '11955550020', now() - interval '120 days') RETURNING id INTO v_pk;
    INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, expires_at)
    VALUES (v_loja, v_pk, v_pac, 4, now() + interval '90 days') RETURNING id INTO v_cp;
    FOR i IN 1..2 LOOP
      WITH c AS (INSERT INTO public.whatsapp_conversations (shop_id, phone, client_id)
                 VALUES (v_loja, '551195555002' || i, v_pk) RETURNING id)
      INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, status)
        SELECT c.id, v_loja, 'inbound', 'marca ' || i, 'delivered' FROM c;
    END LOOP;
    SET LOCAL session_replication_role = origin;

    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    SELECT m.id INTO v_msg FROM public.whatsapp_messages m WHERE m.shop_id = v_loja AND m.body = 'marca 1';
    SELECT * INTO r FROM public.sofia_reservar_por_mensagem(v_msg, gen_random_uuid(), v_loja, v_prof, v_serv, v_pk,
      v_dia, v_dia + interval '30 minutes', 50);
    IF NOT r.ok OR r.pacote_consumido OR (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 0
       OR (SELECT price FROM public.appointments WHERE id = r.reserva_id) <> 50 THEN
      RAISE EXCEPTION 'a conferir: devia marcar sem consumir o pacote: %', row_to_json(r);
    END IF;
    -- a reserva nova não libera a ficha
    PERFORM pg_temp.confere('depois de marcar', v_pk, true);

    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dona, 'role', 'authenticated')::text, true);
    v_conf := (public.brizu_confirmar_numero_da_ficha(v_pk) ->> 'tem_pacote')::boolean;
    IF v_conf IS NOT TRUE THEN RAISE EXCEPTION 'a equipe não viu o pacote'; END IF;
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    SELECT m.id INTO v_msg FROM public.whatsapp_messages m WHERE m.shop_id = v_loja AND m.body = 'marca 2';
    SELECT * INTO r FROM public.sofia_reservar_por_mensagem(v_msg, gen_random_uuid(), v_loja, v_prof, v_serv, v_pk,
      v_dia + interval '1 hour', v_dia + interval '90 minutes', 50);
    IF NOT r.ok OR NOT r.pacote_consumido THEN
      RAISE EXCEPTION 'confirmada: devia voltar a consumir o pacote: %', row_to_json(r);
    END IF;
    PERFORM set_config('request.jwt.claims', '', true);
  END;
END $$;

ROLLBACK;
