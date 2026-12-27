-- Agendamento feito logado em ficha que não é da conta (migração
-- 20261124002330, coluna appointments.agendado_por), pela API de verdade:
-- papel authenticated com o JWT de cada pessoa (roda como supabase_admin; ver
-- scripts/test-db-local.mjs).
--   quem agendou (Z): lê o agendamento, os nomes de serviço, profissional e
--     loja pelas views client_booked_*, vê a política e cancela; NÃO lê a
--     ficha nem outro agendamento da mesma ficha;
--   dono da ficha (F): continua vendo os dois agendamentos da ficha;
--   outro usuário (O): não vê nada, não cancela, não vê a política;
--   agendado_por só pelo servidor: a equipe não grava a coluna (UPDATE nem
--     INSERT), função SECURITY DEFINER grava; o resto do agendamento a equipe
--     continua mudando;
--   conta apagada (LGPD): agendado_por vira NULL.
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
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- roda um comando como alguém; devolve 'ok:<linhas>' ou '42501:<motivo>'
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v int;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  BEGIN
    EXECUTE _sql;
    GET DIAGNOSTICS v = ROW_COUNT;
    RESET ROLE;
    RETURN 'ok:' || v;
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    RETURN '42501:' || SQLERRM;
  END;
END $f$;
-- conta linhas de uma consulta como alguém
CREATE FUNCTION pg_temp.conta(_quem text, _sql text) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE v int;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  EXECUTE 'SELECT count(*) FROM (' || _sql || ') x' INTO v;
  RESET ROLE;
  RETURN v;
END $f$;
-- caminho do servidor: função SECURITY DEFINER que grava agendado_por
CREATE FUNCTION pg_temp.servidor_grava(_apt uuid, _conta uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER AS $f$
  UPDATE public.appointments SET agendado_por = _conta WHERE id = _apt
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.confere(boolean, text), pg_temp.id(text),
  pg_temp.tenta(text, text), pg_temp.conta(text, text), pg_temp.servidor_grava(uuid, uuid) TO PUBLIC;

-- montagem
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_z uuid := gen_random_uuid();
  v_f uuid := gen_random_uuid(); v_o uuid := gen_random_uuid();
  v_loja uuid; v_prof uuid; v_serv uuid; v_ficha uuid; v_a uuid;
  v_ini timestamptz := date_trunc('hour', now()) + interval '5 days';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-agendado-por-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_z, v_f, v_o]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Agendado Por', 'prova-agendado-por-' || replace(v_dona::text, '-', ''),
          now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prof Prova', true)
  RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte Prova', 50, 30)
  RETURNING id INTO v_serv;
  -- ficha da loja ligada à conta F (o telefone que Z usou ao agendar)
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  VALUES (v_loja, 'Dona Da Ficha', '11922220001', v_f) RETURNING id INTO v_ficha;
  INSERT INTO ids VALUES ('dona', v_dona), ('z', v_z), ('f', v_f), ('o', v_o), ('loja', v_loja),
    ('prof', v_prof), ('serv', v_serv), ('ficha', v_ficha);
  -- agendamento que Z fez logado na ficha de F
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_ini, v_ini + interval '30 minutes', 'confirmed', 50, v_z)
  RETURNING id INTO v_a; INSERT INTO ids VALUES ('apt_z', v_a);
  -- agendamento da mesma ficha feito por F (Z não vê)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_ini + interval '1 hour', v_ini + interval '90 minutes', 'confirmed', 50)
  RETURNING id INTO v_a; INSERT INTO ids VALUES ('apt_f', v_a);
  SET LOCAL session_replication_role = origin;
END $$;

-- estrutura
DO $$
BEGIN
  PERFORM pg_temp.confere(EXISTS (
    SELECT 1 FROM pg_constraint k
     WHERE k.conrelid = 'public.appointments'::regclass AND k.contype = 'f'
       AND k.confrelid = 'auth.users'::regclass AND k.confdeltype = 'n'
       AND k.conkey = ARRAY[(SELECT attnum FROM pg_attribute
                              WHERE attrelid = 'public.appointments'::regclass AND attname = 'agendado_por')]),
    'agendado_por sem chave estrangeira para auth.users com ON DELETE SET NULL');
  PERFORM pg_temp.confere(EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'appointments'
       AND indexdef ILIKE '%(agendado_por)%'),
    'agendado_por sem índice');
  PERFORM pg_temp.confere(
    NOT has_function_privilege('anon', 'public.eh_agendamento_do_usuario(uuid, uuid)', 'EXECUTE'),
    'anon executa eh_agendamento_do_usuario');
END $$;

-- leitura
DO $$
DECLARE v int;
BEGIN
  v := pg_temp.conta('z', format('SELECT 1 FROM public.appointments WHERE id = %L', pg_temp.id('apt_z')));
  PERFORM pg_temp.confere(v = 1, 'quem agendou logado não vê o próprio agendamento: ' || v);
  v := pg_temp.conta('z', format('SELECT 1 FROM public.appointments WHERE id = %L', pg_temp.id('apt_f')));
  PERFORM pg_temp.confere(v = 0, 'quem agendou vê outro agendamento da ficha: ' || v);
  v := pg_temp.conta('z', format('SELECT 1 FROM public.clients WHERE id = %L', pg_temp.id('ficha')));
  PERFORM pg_temp.confere(v = 0, 'quem agendou lê a ficha de outra pessoa: ' || v);
  v := pg_temp.conta('z', format('SELECT 1 FROM public.client_booked_services WHERE id = %L', pg_temp.id('serv')))
     + pg_temp.conta('z', format('SELECT 1 FROM public.client_booked_professionals WHERE id = %L', pg_temp.id('prof')))
     + pg_temp.conta('z', format('SELECT 1 FROM public.client_booked_shops WHERE id = %L', pg_temp.id('loja')));
  PERFORM pg_temp.confere(v = 3, 'card incompleto para quem agendou (serviço, profissional, loja): ' || v);
  v := pg_temp.conta('z', format('SELECT 1 FROM public.brizu_contato_das_minhas_lojas() WHERE shop_id = %L', pg_temp.id('loja')));
  PERFORM pg_temp.confere(v = 1, 'quem agendou logado não recebe o contato do estabelecimento: ' || v);
  -- o mesmo pelo embed que o /app usa
  PERFORM pg_temp.como(pg_temp.id('z'));
  SELECT count(*) INTO v FROM public.appointments a
    JOIN public.client_booked_services s ON s.id = a.service_id
    JOIN public.client_booked_professionals p ON p.id = a.professional_id
   WHERE a.agendado_por = pg_temp.id('z');
  RESET ROLE;
  PERFORM pg_temp.confere(v = 1, 'embed do /app sem serviço ou profissional: ' || v);

  v := pg_temp.conta('f', format('SELECT 1 FROM public.appointments WHERE id IN (%L, %L)',
                                 pg_temp.id('apt_z'), pg_temp.id('apt_f')));
  PERFORM pg_temp.confere(v = 2, 'dono da ficha deixou de ver os agendamentos dela: ' || v);

  v := pg_temp.conta('o', format('SELECT 1 FROM public.appointments WHERE id IN (%L, %L)',
                                 pg_temp.id('apt_z'), pg_temp.id('apt_f')))
     + pg_temp.conta('o', 'SELECT 1 FROM public.client_booked_services')
     + pg_temp.conta('o', 'SELECT 1 FROM public.client_booked_professionals')
     + pg_temp.conta('o', 'SELECT 1 FROM public.client_booked_shops')
     + pg_temp.conta('o', 'SELECT 1 FROM public.brizu_contato_das_minhas_lojas()');
  PERFORM pg_temp.confere(v = 0, 'outro usuário vê agendamento ou nome: ' || v);
END $$;

-- política de cancelamento
DO $$
DECLARE v int;
BEGIN
  v := pg_temp.conta('z', format('SELECT * FROM public.politica_de_cancelamento_do_agendamento(%L)', pg_temp.id('apt_z')));
  PERFORM pg_temp.confere(v = 1, 'quem agendou não vê a política: ' || v);
  v := pg_temp.conta('o', format('SELECT * FROM public.politica_de_cancelamento_do_agendamento(%L)', pg_temp.id('apt_z')));
  PERFORM pg_temp.confere(v = 0, 'outro usuário vê a política: ' || v);
  v := pg_temp.conta('z', format('SELECT * FROM public.politica_de_cancelamento_do_agendamento(%L)', pg_temp.id('apt_f')));
  PERFORM pg_temp.confere(v = 0, 'quem agendou vê a política de outro agendamento da ficha: ' || v);
END $$;

-- agendado_por só pelo servidor. 1ª barreira: a API não tem INSERT nem UPDATE
-- em appointments (as escritas vão por RPC SECURITY DEFINER).
DO $$
BEGIN
  PERFORM pg_temp.confere(
    NOT has_column_privilege('authenticated', 'public.appointments', 'agendado_por', 'UPDATE')
    AND NOT has_column_privilege('authenticated', 'public.appointments', 'agendado_por', 'INSERT')
    AND NOT has_column_privilege('anon', 'public.appointments', 'agendado_por', 'UPDATE')
    AND NOT has_column_privilege('anon', 'public.appointments', 'agendado_por', 'INSERT'),
    'a API (authenticated/anon) pode gravar agendado_por');
END $$;
-- 2ª barreira: o gatilho. Simula um GRANT futuro (desfeito no ROLLBACK do
-- teste) e confere que a equipe, mesmo com a política de escrita da loja,
-- não grava a coluna.
GRANT INSERT, UPDATE ON public.appointments TO authenticated;
DO $$
DECLARE r text;
BEGIN
  r := pg_temp.tenta('dona', format('UPDATE public.appointments SET agendado_por = %L WHERE id = %L',
                                    pg_temp.id('o'), pg_temp.id('apt_z')));
  PERFORM pg_temp.confere(r LIKE '42501:%agendado_por_so_pelo_servidor%', 'equipe trocou agendado_por: ' || r);
  r := pg_temp.tenta('dona', format('UPDATE public.appointments SET agendado_por = NULL WHERE id = %L',
                                    pg_temp.id('apt_z')));
  PERFORM pg_temp.confere(r LIKE '42501:%agendado_por_so_pelo_servidor%', 'equipe apagou agendado_por: ' || r);
  r := pg_temp.tenta('dona', format(
    'INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, agendado_por)
     VALUES (%L, %L, %L, %L, now() + interval ''9 days'', now() + interval ''9 days 30 minutes'', ''confirmed'', 50, %L)',
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('ficha'), pg_temp.id('o')));
  PERFORM pg_temp.confere(r LIKE '42501:%agendado_por_so_pelo_servidor%', 'equipe criou agendamento com agendado_por: ' || r);
  -- o resto do agendamento a equipe continua mudando
  r := pg_temp.tenta('dona', format('UPDATE public.appointments SET notes = ''pela equipe'' WHERE id = %L',
                                    pg_temp.id('apt_z')));
  PERFORM pg_temp.confere(r = 'ok:1', 'equipe deixou de mudar o agendamento: ' || r);
  -- quem agendou não muda o agendamento pela API (nenhuma política de escrita)
  r := pg_temp.tenta('z', format('UPDATE public.appointments SET agendado_por = %L WHERE id = %L',
                                 pg_temp.id('o'), pg_temp.id('apt_z')));
  PERFORM pg_temp.confere(r IN ('ok:0') OR r LIKE '42501:%', 'quem agendou gravou no agendamento: ' || r);
  PERFORM pg_temp.confere((SELECT agendado_por FROM public.appointments WHERE id = pg_temp.id('apt_z')) = pg_temp.id('z'),
    'agendado_por mudou pela API');
  -- série pela equipe (com o GRANT simulado): só a CÓPIA do pai passa
  r := pg_temp.tenta('dona', format(
    'INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, recurrence_parent_id)
     VALUES (%L, %L, %L, %L, now() + interval ''21 days'', now() + interval ''21 days 30 minutes'', ''confirmed'', 50, %L)',
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('ficha'), pg_temp.id('apt_z')));
  PERFORM pg_temp.confere(r = 'ok:1', 'equipe não criou repetição da série: ' || r);
  PERFORM pg_temp.confere((SELECT agendado_por FROM public.appointments
                            WHERE recurrence_parent_id = pg_temp.id('apt_z')
                              AND starts_at > now() + interval '20 days' AND starts_at < now() + interval '22 days') = pg_temp.id('z'),
    'repetição criada pela equipe não herdou agendado_por do pai');
  r := pg_temp.tenta('dona', format(
    'INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, recurrence_parent_id, agendado_por)
     VALUES (%L, %L, %L, %L, now() + interval ''28 days'', now() + interval ''28 days 30 minutes'', ''confirmed'', 50, %L, %L)',
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('ficha'), pg_temp.id('apt_z'), pg_temp.id('o')));
  PERFORM pg_temp.confere(r LIKE '42501:%agendado_por_so_pelo_servidor%', 'equipe pôs outro agendado_por numa repetição: ' || r);
  -- ligar ao pai DEPOIS (UPDATE de recurrence_parent_id, como brizu_criar_recorrencia)
  WITH novo AS (
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('ficha'),
            now() + interval '35 days', now() + interval '35 days 30 minutes', 'confirmed', 50)
    RETURNING id)
  INSERT INTO ids SELECT 'avulso', id FROM novo;
  r := pg_temp.tenta('dona', format('UPDATE public.appointments SET recurrence_parent_id = %L WHERE id = %L',
                                    pg_temp.id('apt_z'), pg_temp.id('avulso')));
  PERFORM pg_temp.confere(r = 'ok:1' AND (SELECT agendado_por FROM public.appointments WHERE id = pg_temp.id('avulso')) = pg_temp.id('z'),
    'ligar a repetição ao pai por UPDATE não herdou agendado_por: ' || r);
  DELETE FROM public.appointments WHERE recurrence_parent_id = pg_temp.id('apt_z');
  -- função do servidor (SECURITY DEFINER) grava
  PERFORM pg_temp.como(pg_temp.id('o'));
  PERFORM pg_temp.servidor_grava(pg_temp.id('apt_f'), pg_temp.id('o'));
  RESET ROLE;
  PERFORM pg_temp.confere((SELECT agendado_por FROM public.appointments WHERE id = pg_temp.id('apt_f')) = pg_temp.id('o'),
    'função do servidor não gravou agendado_por');
  PERFORM pg_temp.servidor_grava(pg_temp.id('apt_f'), NULL);
END $$;
REVOKE INSERT, UPDATE ON public.appointments FROM authenticated;

-- série: a repetição da MESMA ficha e loja herda o agendado_por do pai quando
-- brizu_criar_recorrencia liga recurrence_parent_id; a de outra ficha não herda
DO $$
DECLARE v_filho uuid; v_outro uuid; v_ficha2 uuid; v_serv2 uuid; v int;
  v_base timestamptz := (SELECT starts_at FROM public.appointments WHERE id = pg_temp.id('apt_z'));
BEGIN
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('ficha'),
          v_base + interval '7 days', v_base + interval '7 days 30 minutes', 'confirmed', 50)
  RETURNING id INTO v_filho;
  UPDATE public.appointments SET recurrence_parent_id = pg_temp.id('apt_z'), recurrence_rule = 'FREQ=WEEKLY'
   WHERE id = v_filho;
  PERFORM pg_temp.confere((SELECT agendado_por FROM public.appointments WHERE id = v_filho) = pg_temp.id('z'),
    'repetição da série não herdou agendado_por do pai');
  v := pg_temp.conta('z', format('SELECT 1 FROM public.appointments WHERE id = %L', v_filho));
  PERFORM pg_temp.confere(v = 1, 'quem agendou não vê a repetição da série: ' || v);
  -- repetição ligada ao pai mas de OUTRA ficha: não herda
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Outra Ficha', '11922220002')
  RETURNING id INTO v_ficha2;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), v_ficha2,
          v_base + interval '14 days', v_base + interval '14 days 30 minutes', 'confirmed', 50)
  RETURNING id INTO v_outro;
  UPDATE public.appointments SET recurrence_parent_id = pg_temp.id('apt_z') WHERE id = v_outro;
  PERFORM pg_temp.confere((SELECT agendado_por FROM public.appointments WHERE id = v_outro) IS NULL,
    'repetição de outra ficha herdou agendado_por');
  DELETE FROM public.appointments WHERE id IN (v_filho, v_outro);
  -- agendamento AVULSO da mesma ficha (anterior ao pai) religado ao pai: não é
  -- repetição de verdade, não herda (achado ALTO do Codex, rodada 6)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('ficha'),
          v_base - interval '2 days', v_base - interval '2 days' + interval '30 minutes', 'confirmed', 50)
  RETURNING id INTO v_outro;
  UPDATE public.appointments SET recurrence_parent_id = pg_temp.id('apt_z') WHERE id = v_outro;
  PERFORM pg_temp.confere((SELECT agendado_por FROM public.appointments WHERE id = v_outro) IS NULL,
    'agendamento avulso anterior ao pai herdou agendado_por ao ser religado');
  v := pg_temp.conta('z', format('SELECT 1 FROM public.appointments WHERE id = %L', v_outro));
  PERFORM pg_temp.confere(v = 0, 'quem agendou vê o agendamento avulso religado: ' || v);
  DELETE FROM public.appointments WHERE id = v_outro;
  -- e um de OUTRO serviço, depois do pai: também não herda
  INSERT INTO public.services (shop_id, name, price, duration_minutes)
  VALUES (pg_temp.id('loja'), 'Barba Prova', 40, 30) RETURNING id INTO v_serv2;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), v_serv2, pg_temp.id('ficha'),
          v_base + interval '21 days', v_base + interval '21 days 30 minutes', 'confirmed', 50)
  RETURNING id INTO v_outro;
  UPDATE public.appointments SET recurrence_parent_id = pg_temp.id('apt_z') WHERE id = v_outro;
  PERFORM pg_temp.confere((SELECT agendado_por FROM public.appointments WHERE id = v_outro) IS NULL,
    'agendamento de outro serviço herdou agendado_por ao ser religado');
  DELETE FROM public.appointments WHERE id = v_outro;
END $$;

-- remarcação: a autorização passa para quem agendou (o resultado depois dela,
-- como fora do expediente, não importa aqui) e não passa para os outros
DO $$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('o'));
  SELECT * INTO r FROM public.reschedule_appointment_authorized(pg_temp.id('apt_z'), now() + interval '6 days');
  RESET ROLE;
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'not_authorized', 'outro usuário passou da autorização da remarcação: ' || coalesce(r.error, 'ok'));
  PERFORM pg_temp.como(pg_temp.id('z'));
  SELECT * INTO r FROM public.reschedule_appointment_authorized(pg_temp.id('apt_f'), now() + interval '6 days');
  RESET ROLE;
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'not_authorized', 'quem agendou remarcou outro agendamento da ficha: ' || coalesce(r.error, 'ok'));
  PERFORM pg_temp.como(pg_temp.id('z'));
  SELECT * INTO r FROM public.reschedule_appointment_authorized(pg_temp.id('apt_z'), now() + interval '6 days');
  RESET ROLE;
  PERFORM pg_temp.confere(r.error IS DISTINCT FROM 'not_authorized', 'quem agendou não passou da autorização da remarcação');
  PERFORM pg_temp.como(pg_temp.id('f'));
  SELECT * INTO r FROM public.reschedule_appointment_authorized(pg_temp.id('apt_f'), now() + interval '6 days');
  RESET ROLE;
  PERFORM pg_temp.confere(r.error IS DISTINCT FROM 'not_authorized', 'dono da ficha deixou de passar da autorização da remarcação');
END $$;

-- cancelamento
DO $$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('o'));
  SELECT * INTO r FROM public.cancel_appointment(pg_temp.id('apt_z'), 'prova');
  RESET ROLE;
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'forbidden', 'outro usuário cancelou: ' || coalesce(r.error, 'ok'));
  PERFORM pg_temp.como(pg_temp.id('z'));
  SELECT * INTO r FROM public.cancel_appointment(pg_temp.id('apt_f'), 'prova');
  RESET ROLE;
  PERFORM pg_temp.confere(NOT r.ok AND r.error = 'forbidden', 'quem agendou cancelou outro agendamento da ficha: ' || coalesce(r.error, 'ok'));
  PERFORM pg_temp.como(pg_temp.id('z'));
  SELECT * INTO r FROM public.cancel_appointment(pg_temp.id('apt_z'), 'prova');
  RESET ROLE;
  PERFORM pg_temp.confere(r.ok, 'quem agendou não cancelou o próprio agendamento: ' || coalesce(r.error, '?'));
  PERFORM pg_temp.confere((SELECT status::text FROM public.appointments WHERE id = pg_temp.id('apt_z')) = 'canceled',
    'cancelamento não gravou');
END $$;

-- conta apagada (LGPD): agendado_por vira NULL, o agendamento fica
DO $$
BEGIN
  DELETE FROM auth.users WHERE id = pg_temp.id('z');
  PERFORM pg_temp.confere((SELECT agendado_por IS NULL FROM public.appointments WHERE id = pg_temp.id('apt_z')),
    'conta apagada e agendado_por continua');
END $$;

DO $$ BEGIN RAISE NOTICE 'ok: agendado_por — quem agendou lê, vê o card e a política e cancela sem ver a ficha; dono da ficha vê tudo; outro não vê nada; só o servidor grava a coluna; conta apagada vira NULL'; END $$;
ROLLBACK;
