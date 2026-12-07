-- RPCs chamadas pela sessão do usuário que passaram a ter EXECUTE para
-- `authenticated` (migração 20261124001970), pela API de verdade: sessão
-- authenticator com o papel e o JWT de cada pessoa (por isso roda como
-- supabase_admin; ver scripts/test-db-local.mjs).
--   consume_package_session (baixa manual): recepção e gerente dão baixa;
--     profissional e outra loja não (42501); loja em modo leitura: read_only;
--     o servidor (service_role) segue podendo.
--   seed_default_business_hours: dona cria os dias que faltam; recepção e loja em
--     modo leitura não (42501).
--   check_slot_conflict: membro consulta; outra loja e profissional de outra loja
--     não (42501).
--   hold_slot / release_hold: cliente logado trava e solta a própria trava; outro
--     usuário não solta a trava alheia.
--   anon não executa nenhuma delas.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.servidor() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  EXECUTE 'SET LOCAL ROLE service_role';
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE FUNCTION pg_temp.usadas(_n text) RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT sessions_used FROM public.client_packages WHERE id = (SELECT id FROM ids WHERE nome = _n)
$f$;
CREATE FUNCTION pg_temp.dias(_n text) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT count(*) FROM public.business_hours WHERE shop_id = (SELECT id FROM ids WHERE nome = _n)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.servidor(), pg_temp.confere(boolean, text),
  pg_temp.id(text), pg_temp.usadas(text), pg_temp.dias(text) TO PUBLIC;

-- montagem
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_gerente uuid := gen_random_uuid();
  v_recep uuid := gen_random_uuid(); v_prof_u uuid := gen_random_uuid();
  v_dona_b uuid := gen_random_uuid(); v_dona_r uuid := gen_random_uuid();
  v_cliente uuid := gen_random_uuid(); v_outro uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_loja_r uuid; v_prof uuid; v_prof_b uuid; v_prof_r uuid;
  v_serv uuid; v_cli uuid; v_cli_r uuid; v_pac uuid; v_pac_r uuid; v_id uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-rpcs-dona-' || v_dona || '@teste.invalid'),
    (v_gerente, 'prova-rpcs-gerente-' || v_gerente || '@teste.invalid'),
    (v_recep, 'prova-rpcs-recep-' || v_recep || '@teste.invalid'),
    (v_prof_u, 'prova-rpcs-prof-' || v_prof_u || '@teste.invalid'),
    (v_dona_b, 'prova-rpcs-donab-' || v_dona_b || '@teste.invalid'),
    (v_dona_r, 'prova-rpcs-donar-' || v_dona_r || '@teste.invalid'),
    (v_cliente, 'prova-rpcs-cliente-' || v_cliente || '@teste.invalid'),
    (v_outro, 'prova-rpcs-outro-' || v_outro || '@teste.invalid');
  -- loja A aberta a agendamento online (em teste, com o link de agendamento)
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, marketplace_visible, plan_status, bookings_enabled)
  VALUES (v_dona, 'Prova RPCs A', 'prova-rpcs-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days', true, 'active', true)
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at)
  VALUES (v_dona_b, 'Prova RPCs B', 'prova-rpcs-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  -- loja R em modo leitura (assinatura cancelada)
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, plan_status)
  VALUES (v_dona_r, 'Prova RPCs R', 'prova-rpcs-r-' || replace(v_dona_r::text, '-', ''), NULL, 'canceled')
  RETURNING id INTO v_loja_r;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_gerente, 'manager'), (v_loja, v_recep, 'reception'),
    (v_loja, v_prof_u, 'professional'), (v_loja_b, v_dona_b, 'owner'), (v_loja_r, v_dona_r, 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_prof_u, true) RETURNING id INTO v_prof;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja_b, 'Bia', true) RETURNING id INTO v_prof_b;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja_r, 'Rui', true) RETURNING id INTO v_prof_r;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente A', '11900000301') RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_r, 'Cliente R', '11900000303') RETURNING id INTO v_cli_r;
  INSERT INTO public.service_packages (shop_id, name, total_sessions) VALUES (v_loja, 'Pacote A', 5) RETURNING id INTO v_pac;
  INSERT INTO public.service_packages (shop_id, name, total_sessions) VALUES (v_loja_r, 'Pacote R', 5) RETURNING id INTO v_pac_r;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used, status)
  VALUES (v_loja, v_cli, v_pac, 5, 0, 'active') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('pacote', v_id);
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used, status)
  VALUES (v_loja_r, v_cli_r, v_pac_r, 5, 0, 'active') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('pacote_r', v_id);
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used, status, expires_at)
  VALUES (v_loja, v_cli, v_pac, 5, 0, 'active', now() - interval '1 day') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('pacote_vencido', v_id);
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used, status)
  VALUES (v_loja, v_cli, v_pac, 5, 5, 'active') RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('pacote_cheio', v_id);
  INSERT INTO ids VALUES ('dona', v_dona), ('gerente', v_gerente), ('recep', v_recep), ('prof', v_prof_u),
    ('dona_b', v_dona_b), ('dona_r', v_dona_r), ('cliente', v_cliente), ('outro', v_outro),
    ('loja', v_loja), ('loja_b', v_loja_b), ('loja_r', v_loja_r), ('prof_a', v_prof), ('prof_b', v_prof_b), ('serv', v_serv);
  SET LOCAL session_replication_role = origin;
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- ===== baixa manual de sessão de pacote
DO $$
DECLARE r record; p record;
BEGIN
  FOR p IN SELECT * FROM (VALUES ('recep'), ('gerente')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(p.quem));
    SELECT * INTO r FROM public.consume_package_session(pg_temp.id('pacote'));
    RESET ROLE;
    PERFORM pg_temp.confere(r.ok, p.quem || ' deveria dar baixa, veio ' || coalesce(r.error, '?'));
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.usadas('pacote') = 2, 'deveriam ser 2 sessões usadas');
  FOR p IN SELECT * FROM (VALUES ('prof'), ('dona_b')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(p.quem));
    BEGIN
      PERFORM public.consume_package_session(pg_temp.id('pacote'));
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % deu baixa no pacote', p.quem;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
    END;
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.usadas('pacote') = 2, 'quem não pode não pode gastar sessão');
  -- pacote que não existe: not_found (não "sem permissão")
  PERFORM pg_temp.como(pg_temp.id('recep'));
  SELECT * INTO r FROM public.consume_package_session(gen_random_uuid());
  RESET ROLE;
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'not_found', 'pacote inexistente: not_found, veio ' || coalesce(r.error, 'ok'));
  -- loja em modo leitura
  PERFORM pg_temp.como(pg_temp.id('dona_r'));
  SELECT * INTO r FROM public.consume_package_session(pg_temp.id('pacote_r'));
  RESET ROLE;
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'read_only', 'loja em modo leitura: read_only, veio ' || coalesce(r.error, 'ok'));
  PERFORM pg_temp.confere(pg_temp.usadas('pacote_r') = 0, 'loja em modo leitura não pode gastar sessão');
  -- o servidor (como a reserva da Sofia) segue podendo
  PERFORM pg_temp.servidor();
  SELECT * INTO r FROM public.consume_package_session(pg_temp.id('pacote'));
  RESET ROLE;
  PERFORM pg_temp.confere(r.ok AND pg_temp.usadas('pacote') = 3, 'o servidor deveria dar baixa');
  -- pacote vencido e pacote esgotado: recusados, sem gastar sessão
  PERFORM pg_temp.como(pg_temp.id('recep'));
  SELECT * INTO r FROM public.consume_package_session(pg_temp.id('pacote_vencido'));
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'expired', 'pacote vencido: expired, veio ' || coalesce(r.error, 'ok'));
  SELECT * INTO r FROM public.consume_package_session(pg_temp.id('pacote_cheio'));
  RESET ROLE;
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'depleted', 'pacote esgotado: depleted, veio ' || coalesce(r.error, 'ok'));
  PERFORM pg_temp.confere(pg_temp.usadas('pacote_vencido') = 0 AND pg_temp.usadas('pacote_cheio') = 5,
    'vencido e esgotado não podem gastar sessão');
END $$;

-- ===== horário padrão da loja
DO $$
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recep'));
  BEGIN
    PERFORM public.seed_default_business_hours(pg_temp.id('loja'));
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: a recepção criou o horário da loja';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  PERFORM pg_temp.como(pg_temp.id('dona_r'));
  BEGIN
    PERFORM public.seed_default_business_hours(pg_temp.id('loja_r'));
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: loja em modo leitura ganhou horário';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  PERFORM pg_temp.confere(pg_temp.dias('loja') = 0 AND pg_temp.dias('loja_r') = 0, 'recusados não podem gravar horário');
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.seed_default_business_hours(pg_temp.id('loja'));
  PERFORM public.seed_default_business_hours(pg_temp.id('loja'));  -- de novo: só os que faltam
  RESET ROLE;
  PERFORM pg_temp.confere(pg_temp.dias('loja') = 7, 'a dona deveria criar os 7 dias, uma vez só');
END $$;

-- ===== conflito de horário (só leitura)
DO $$
DECLARE c boolean;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recep'));
  c := public.check_slot_conflict(pg_temp.id('loja'), pg_temp.id('prof_a'), now() + interval '1 day', now() + interval '1 day 1 hour', NULL);
  RESET ROLE;
  PERFORM pg_temp.confere(c IS FALSE, 'a recepção deveria consultar (horário livre)');
  PERFORM pg_temp.como(pg_temp.id('dona_b'));
  BEGIN
    PERFORM public.check_slot_conflict(pg_temp.id('loja'), pg_temp.id('prof_a'), now() + interval '1 day', now() + interval '1 day 1 hour', NULL);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: outra loja consultou a agenda';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  PERFORM pg_temp.como(pg_temp.id('recep'));
  BEGIN
    PERFORM public.check_slot_conflict(pg_temp.id('loja'), pg_temp.id('prof_b'), now() + interval '1 day', now() + interval '1 day 1 hour', NULL);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: a recepção sondou o profissional de outra loja';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
END $$;

-- ===== trava de horário do agendamento online
DO $$
DECLARE r record; solto boolean; i integer;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('cliente'));
  SELECT * INTO r FROM public.hold_slot(pg_temp.id('loja'), pg_temp.id('prof_a'), pg_temp.id('serv'), NULL,
    now() + interval '2 days', now() + interval '2 days 1 hour', 90);
  RESET ROLE;
  PERFORM pg_temp.confere(r.ok AND r.hold_id IS NOT NULL, 'o cliente logado deveria travar o horário, veio ' || coalesce(r.error, '?'));
  INSERT INTO ids VALUES ('trava', r.hold_id);
  -- outro usuário não solta a trava alheia
  PERFORM pg_temp.como(pg_temp.id('outro'));
  solto := public.release_hold(pg_temp.id('trava'));
  RESET ROLE;
  PERFORM pg_temp.confere(solto IS FALSE, 'outro usuário não pode soltar a trava alheia');
  PERFORM pg_temp.como(pg_temp.id('cliente'));
  solto := public.release_hold(pg_temp.id('trava'));
  RESET ROLE;
  PERFORM pg_temp.confere(solto IS TRUE, 'o cliente deveria soltar a própria trava');

  -- o que a função recusa por dentro (por isso o grant é seguro)
  PERFORM pg_temp.como(pg_temp.id('cliente'));
  -- profissional de OUTRA loja
  SELECT * INTO r FROM public.hold_slot(pg_temp.id('loja'), pg_temp.id('prof_b'), pg_temp.id('serv'), NULL,
    now() + interval '2 days', now() + interval '2 days 1 hour', 90);
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'invalid_professional', 'profissional de outra loja, veio ' || coalesce(r.error, 'ok'));
  -- loja fechada a agendamento online, para quem não é da loja
  SELECT * INTO r FROM public.hold_slot(pg_temp.id('loja_b'), pg_temp.id('prof_b'), NULL, NULL,
    now() + interval '2 days', now() + interval '2 days 1 hour', 90);
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'bookings_closed', 'loja fechada, veio ' || coalesce(r.error, 'ok'));
  -- teto de 3 travas por usuário
  FOR i IN 1..3 LOOP
    SELECT * INTO r FROM public.hold_slot(pg_temp.id('loja'), pg_temp.id('prof_a'), pg_temp.id('serv'), NULL,
      now() + make_interval(days => 3, hours => i * 2), now() + make_interval(days => 3, hours => i * 2 + 1), 90);
    PERFORM pg_temp.confere(r.ok, 'trava ' || i || ' de 3 deveria passar, veio ' || coalesce(r.error, '?'));
  END LOOP;
  SELECT * INTO r FROM public.hold_slot(pg_temp.id('loja'), pg_temp.id('prof_a'), pg_temp.id('serv'), NULL,
    now() + interval '3 days 10 hours', now() + interval '3 days 11 hours', 90);
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'too_many_holds', '4ª trava deveria esbarrar no teto, veio ' || coalesce(r.error, 'ok'));
  RESET ROLE;
END $$;

RESET SESSION AUTHORIZATION;

-- ===== conexão direta do banco (session_user supabase_admin) com JWT de usuário:
-- nunca passa como servidor (auditoria, rodada 2)
DO $$
DECLARE v_antes integer := pg_temp.usadas('pacote');
BEGIN
  PERFORM pg_temp.confere(session_user = 'supabase_admin', 'a prova precisa de session_user supabase_admin');
  PERFORM pg_temp.como(pg_temp.id('dona_b'));
  BEGIN
    PERFORM public.consume_package_session(pg_temp.id('pacote'));
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: JWT de usuário de outra loja passou como servidor na baixa';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  PERFORM pg_temp.como(pg_temp.id('dona_b'));
  BEGIN
    PERFORM public.seed_default_business_hours(pg_temp.id('loja'));
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: JWT de usuário de outra loja passou como servidor no horário';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  -- claims vazias (sem papel): também não é servidor (rodada 3, nunca falha aberta)
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.consume_package_session(pg_temp.id('pacote'));
    RAISE EXCEPTION 'FALHOU: claims vazias passaram como servidor na baixa';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    PERFORM public.seed_default_business_hours(pg_temp.id('loja'));
    RAISE EXCEPTION 'FALHOU: claims vazias passaram como servidor no horário';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  PERFORM pg_temp.confere(pg_temp.usadas('pacote') = v_antes, 'a tentativa não pode gastar sessão');
END $$;

-- ===== quem executa
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.consume_package_session(uuid)',
    'public.seed_default_business_hours(uuid)',
    'public.check_slot_conflict(uuid,uuid,timestamptz,timestamptz,uuid)',
    'public.hold_slot(uuid,uuid,uuid,uuid,timestamptz,timestamptz,integer)',
    'public.release_hold(uuid)'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE'), 'anon não pode executar ' || f);
    PERFORM pg_temp.confere(has_function_privilege('authenticated', f, 'EXECUTE')
      AND has_function_privilege('service_role', f, 'EXECUTE'), 'authenticated e service_role executam ' || f);
  END LOOP;
  RAISE NOTICE 'OK: RPCs da sessão (pacote, horário, conflito, trava)';
END $$;

ROLLBACK;
