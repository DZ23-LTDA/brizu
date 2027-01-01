-- Histórico do atendimento (migração 20261124003005), por papel, pela API de verdade (sessão authenticator).
--   a RPC brizu_historico_do_atendimento: a dona, a recepção e o profissional DO atendimento leem (com o NOME de
--     quem fez, "Equipe" sem nome, NULL sem ator, nunca o uuid); o colega, o usuário só cliente, quem é de outra
--     loja e o atendimento inexistente recebem ZERO linhas, iguais (sem oráculo); anon não executa; limite de 50,
--     em ordem cronológica;
--   a tabela: a leitura direta ficou só para quem opera a agenda (o profissional e o colega não leem mais nada).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.confere(boolean, text) TO PUBLIC;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_recep uuid := gen_random_uuid(); v_ana uuid := gen_random_uuid();
  v_beto uuid := gen_random_uuid(); v_sem uuid := gen_random_uuid(); v_cli uuid := gen_random_uuid();
  v_dona_b uuid := gen_random_uuid(); v_ator_sem_nome uuid := gen_random_uuid();
  v_joao uuid := gen_random_uuid(); v_leo uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_p_ana uuid; v_p_beto uuid; v_serv uuid; v_c uuid; v_a uuid; v_b uuid; v_i int;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT x, 'prova-hist-' || x || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_recep, v_ana, v_beto, v_sem, v_cli, v_dona_b, v_ator_sem_nome, v_joao, v_leo]) AS x;
  INSERT INTO public.profiles (id, full_name) VALUES (v_joao, 'João'), (v_leo, 'Léo'), (v_ana, 'Ana Souza'), (v_recep, '  Rui  '), (v_ator_sem_nome, '   ')
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova hist A', 'prova-hist-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova hist B', 'prova-hist-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_recep, 'reception'), (v_loja, v_ana, 'professional'),
    (v_loja, v_beto, 'professional'), (v_loja, v_ator_sem_nome, 'manager'), (v_loja_b, v_dona_b, 'owner');
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_ana, true) RETURNING id INTO v_p_ana;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Beto', v_beto, true) RETURNING id INTO v_p_beto;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Cliente A', '11900000401', v_joao) RETURNING id INTO v_c;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_p_ana, v_serv, v_c, now() - interval '2 hours', now() - interval '1 hour', 'no_show', 80) RETURNING id INTO v_a;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_p_beto, v_serv, v_c, now() - interval '4 hours', now() - interval '3 hours', 'confirmed', 80) RETURNING id INTO v_b;
  -- histórico do atendimento da Ana: confirmado pela Ana, chegada pelo Rui (recepção), falta pela Ana, ator sem nome, sistema
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, criado_em) VALUES
    (v_a, v_loja, 'status', 'pending', 'confirmed', v_ana, 'equipe', NULL, now() - interval '5 hours'),
    (v_a, v_loja, 'checkin', 'confirmed', 'confirmed', v_recep, 'checkin_equipe', NULL, now() - interval '4 hours'),
    (v_a, v_loja, 'status', 'confirmed', 'no_show', v_ana, 'equipe', NULL, now() - interval '3 hours'),
    (v_a, v_loja, 'desfazer_chegada', 'confirmed', 'confirmed', v_ator_sem_nome, 'equipe', 'cliente errado', now() - interval '2 hours'),
    (v_a, v_loja, 'status', 'pending', 'confirmed', NULL, 'sistema', NULL, now() - interval '6 hours'),
    (v_a, v_loja, 'horario', 'confirmed', 'confirmed', v_joao, 'cliente', NULL, now() - interval '7 hours'),
    -- o Léo saiu da equipe depois: não é membro, mas NÃO é o cliente (aparece só com o nome)
    (v_a, v_loja, 'status', 'confirmed', 'confirmed', v_leo, 'equipe', NULL, now() - interval '8 hours');
  -- um atendimento com muito histórico: o limite de 50 devolve os 50 MAIS RECENTES, em ordem cronológica
  FOR v_i IN 1..60 LOOP
    INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, feito_por, origem, criado_em)
    VALUES (v_b, v_loja, 'status', 'pending', 'confirmed', v_beto, 'equipe', now() - (v_i || ' minutes')::interval);
  END LOOP;
  INSERT INTO ids VALUES ('dona', v_dona), ('recep', v_recep), ('ana', v_ana), ('beto', v_beto), ('sem', v_sem),
    ('dona_b', v_dona_b), ('A', v_a), ('B', v_b);
  SET LOCAL session_replication_role = origin;
END $$;

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(text) TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- ===== a RPC: quem lê
DO $$
DECLARE r record; n int; quem text[];
BEGIN
  -- a dona, a recepção e a Ana (profissional do atendimento A) leem as 5 linhas, em ordem cronológica
  FOR r IN SELECT * FROM (VALUES ('dona'), ('recep'), ('ana')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(r.quem));
    SELECT count(*), array_agg(h.quem ORDER BY h.criado_em) INTO n, quem
      FROM public.brizu_historico_do_atendimento(pg_temp.id('A')) h;
    RESET ROLE;
    PERFORM pg_temp.confere(n = 7, r.quem || ' deveria ler 7 linhas do atendimento A, leu ' || n);
    -- ordem: o ex-gerente Léo (-8h), o cliente João (-7h), sistema (-6h), Ana (-5h), Rui (-4h), Ana (-3h), "Equipe" (-2h); o ator sem nome vira "Equipe", sem ator, NULL
    PERFORM pg_temp.confere(quem IS NOT DISTINCT FROM ARRAY['Léo', 'João', NULL, 'Ana Souza', 'Rui', 'Ana Souza', 'Equipe']::text[],
      r.quem || ': os nomes deveriam ser {Léo, João, NULL, Ana Souza, Rui, Ana Souza, Equipe}, vieram ' || coalesce(quem::text, 'nulo'));
  END LOOP;
  -- quem_e_cliente: só o João (cliente, fora da equipe); a equipe (Ana, Rui, o gerente sem nome) e o sistema, não
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM pg_temp.confere(
    (SELECT array_agg(h.quem_e_cliente ORDER BY h.criado_em) FROM public.brizu_historico_do_atendimento(pg_temp.id('A')) h)
      = ARRAY[false, true, false, false, false, false, false]::boolean[],
    'quem_e_cliente: só o João é cliente (o Léo, que saiu da equipe, não)');
  RESET ROLE;
  -- o histórico do atendimento da Ana tem o motivo e a origem no desfazer
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM pg_temp.confere((SELECT motivo FROM public.brizu_historico_do_atendimento(pg_temp.id('A')) WHERE evento = 'desfazer_chegada') = 'cliente errado',
    'o motivo do desfazer deveria vir');
  RESET ROLE;
END $$;

-- ===== a RPC: quem NÃO lê recebe zero linhas, igual ao atendimento que não existe
DO $$
DECLARE r record; n int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('beto', 'A', 'o colega profissional'),
    ('sem',  'A', 'o usuário só cliente, sem vínculo'),
    ('dona_b', 'A', 'a dona de outra loja'),
    ('ana', 'B', 'a Ana no atendimento do Beto')
  ) AS t(quem, alvo, descricao) LOOP
    PERFORM pg_temp.como(pg_temp.id(r.quem));
    SELECT count(*) INTO n FROM public.brizu_historico_do_atendimento(pg_temp.id(r.alvo));
    RESET ROLE;
    PERFORM pg_temp.confere(n = 0, r.descricao || ' deveria ler zero linhas, leu ' || n);
  END LOOP;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT count(*) INTO n FROM public.brizu_historico_do_atendimento(gen_random_uuid());
  RESET ROLE;
  PERFORM pg_temp.confere(n = 0, 'atendimento inexistente: zero linhas, igual a "não é seu"');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT count(*) INTO n FROM public.brizu_historico_do_atendimento(NULL);
  RESET ROLE;
  PERFORM pg_temp.confere(n = 0, 'id nulo: zero linhas');
END $$;

-- ===== o limite de 50: os mais recentes, em ordem cronológica
DO $$
DECLARE n int; primeiro timestamptz; ultimo timestamptz;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('beto'));
  SELECT count(*), min(criado_em), max(criado_em) INTO n, primeiro, ultimo FROM public.brizu_historico_do_atendimento(pg_temp.id('B'));
  RESET ROLE;
  PERFORM pg_temp.confere(n = 50, 'o limite de 50: veio ' || n);
  PERFORM pg_temp.confere(primeiro < ultimo, 'em ordem cronológica');
  -- a ORDEM em que as linhas saem (não só os extremos): cada linha não é anterior à que a precede
  PERFORM pg_temp.como(pg_temp.id('beto'));
  PERFORM pg_temp.confere(
    (SELECT bool_and(t.criado_em >= t.anterior)
       FROM (SELECT h.criado_em, lag(h.criado_em) OVER (ORDER BY h.ord) AS anterior
               FROM public.brizu_historico_do_atendimento(pg_temp.id('B')) WITH ORDINALITY AS h(criado_em, evento, de, para, quem, origem, motivo, ord)) t
      WHERE t.anterior IS NOT NULL),
    'as linhas saem em ordem cronológica crescente');
  RESET ROLE;
  -- os 50 mais recentes: o mais antigo devolvido é de -50 min, não de -60 min
  PERFORM pg_temp.confere(primeiro > now() - interval '51 minutes', 'devolve os 50 MAIS RECENTES');
  PERFORM pg_temp.como(pg_temp.id('beto'));
  PERFORM pg_temp.confere((SELECT count(DISTINCT quem) FROM public.brizu_historico_do_atendimento(pg_temp.id('B'))) = 1, 'o nome do Beto');
  RESET ROLE;
END $$;

-- ===== a tabela: leitura direta só de quem opera a agenda
DO $$
DECLARE n int;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT count(*) INTO n FROM public.appointment_status_history WHERE appointment_id = pg_temp.id('A');
  RESET ROLE;
  PERFORM pg_temp.confere(n = 7, 'a dona lê a tabela direto (7), leu ' || n);
  PERFORM pg_temp.como(pg_temp.id('recep'));
  SELECT count(*) INTO n FROM public.appointment_status_history WHERE appointment_id = pg_temp.id('A');
  RESET ROLE;
  PERFORM pg_temp.confere(n = 7, 'a recepção lê a tabela direto (7), leu ' || n);
  PERFORM pg_temp.como(pg_temp.id('ana'));
  SELECT count(*) INTO n FROM public.appointment_status_history;
  RESET ROLE;
  PERFORM pg_temp.confere(n = 0, 'o profissional não lê mais a tabela direto (era a loja inteira), leu ' || n);
  PERFORM pg_temp.como(pg_temp.id('dona_b'));
  SELECT count(*) INTO n FROM public.appointment_status_history WHERE appointment_id = pg_temp.id('A');
  RESET ROLE;
  PERFORM pg_temp.confere(n = 0, 'a dona de outra loja não lê a tabela da loja A, leu ' || n);
END $$;

RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_historico_do_atendimento(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'public.brizu_historico_do_atendimento(uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.brizu_historico_do_atendimento(uuid)', 'EXECUTE'),
    'só authenticated executa o histórico (anon e service_role não)');
  PERFORM pg_temp.confere(NOT has_table_privilege('anon', 'public.appointment_status_history', 'SELECT'),
    'anon não lê a tabela');
  PERFORM pg_temp.confere((SELECT proconfig FROM pg_proc WHERE oid = 'public.brizu_historico_do_atendimento(uuid)'::regprocedure) = ARRAY['search_path=""'],
    'search_path vazio fixado na função');
  RAISE NOTICE 'OK: histórico do atendimento por papel';
END $$;

ROLLBACK;
