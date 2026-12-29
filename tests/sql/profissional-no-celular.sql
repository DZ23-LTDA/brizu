-- 3464 (item 1.204): o que o profissional faz sozinho. Chaves da dona, pausa e folga, "Atender agora" e a porta geral.
-- Pela API de verdade (sessão authenticator com o JWT de cada pessoa). Roda numa transação e DESFAZ tudo (ROLLBACK).
--   o ATAQUE falha: ninguém além de dona e sócia mexe nas chaves, nem pela tabela; ninguém atende pela agenda de outro; o
--     profissional não marca pela porta geral; não atende por cima de nada nem cria ficha de outro estabelecimento;
--   quem chegou sem ficha é concluído, gera comissão e abre comanda (decisão 11).
-- Só em banco local/de teste: npm run test:db-local
BEGIN;
-- a lista de fusos do Brasil (shops_fuso_chk, 003548) sai só dentro desta transação, que termina em ROLLBACK: o fuso sorteado
-- abaixo, escolhido pela hora de agora, fica fora dela
ALTER TABLE public.shops DROP CONSTRAINT shops_fuso_chk;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  IF _quem = 'anonimo' THEN
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    SET LOCAL ROLE anon;
  ELSE
    IF pg_temp.id(_quem) IS NULL THEN RAISE EXCEPTION 'FALHOU: pessoa % sem id', _quem; END IF;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
  END IF;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN
    v := SQLSTATE || ':' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
-- as chaves do estabelecimento 'loja' pela pessoa
CREATE FUNCTION pg_temp.chaves(_quem text, _pausa boolean, _folga boolean, _atende boolean) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format(
    'SELECT coalesce(r ->> ''code'', (r ->> ''pausa'') || (r ->> ''folga'') || (r ->> ''atende_sem_hora'')) FROM public.brizu_definir_chaves_do_profissional(%L, %L, %L, %L) AS r',
    pg_temp.id('loja'), _pausa, _folga, _atende))
$f$;
-- atender agora: 'ok' ou o código (com os minutos livres)
CREATE FUNCTION pg_temp.atender(_quem text, _agenda text, _servico text, _cliente text, _nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format(
    'SELECT CASE WHEN (r ->> ''ok'')::boolean THEN ''ok'' ELSE (r ->> ''code'') || coalesce(''/'' || (r ->> ''livres''), '''') END FROM public.brizu_atender_agora(%L, %L, %L, %L) AS r',
    pg_temp.id(_agenda), pg_temp.id(_servico), pg_temp.id(_cliente), _nome))
$f$;
-- bloqueia de agora (+_apos) por _minutos
CREATE FUNCTION pg_temp.bloquear(_quem text, _agenda text, _apos interval, _duracao interval) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format(
    'SELECT coalesce(r ->> ''code'', ''ok'') FROM public.brizu_bloquear_minha_agenda(%L, %L, %L, ''Pausa'') AS r',
    pg_temp.id(_agenda), date_trunc('minute', now()) + _apos, date_trunc('minute', now()) + _apos + _duracao))
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text), pg_temp.como(text, text),
  pg_temp.chaves(text, boolean, boolean, boolean), pg_temp.atender(text, text, text, text, text),
  pg_temp.bloquear(text, text, interval, interval) TO PUBLIC;

DO $$
DECLARE
  -- um fuso em que agora é meio-dia: "hoje" não depende da hora em que a prova roda
  v_h integer := extract(hour FROM now() AT TIME ZONE 'UTC')::integer;
  v_fuso text := CASE WHEN v_h >= 12 THEN 'Etc/GMT+' || (v_h - 12) ELSE 'Etc/GMT-' || (12 - v_h) END;
  v_loja uuid; v_b uuid; v_x uuid; q text; v_agora timestamptz := date_trunc('minute', now());
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'bia', 'caio', 'cliente', 'estranho', 'ex', 'dona_b'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email) VALUES (pg_temp.id(q), 'prova-celular-' || pg_temp.id(q) || '@teste.invalid');
  END LOOP;
  INSERT INTO public.shops (owner_id, ramos, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
  VALUES (pg_temp.id('dona'), ARRAY['barbearia'], 'Prova Celular', 'prova-celular-' || pg_temp.id('dona'), 'pro', 'active',
          now() + interval '10 days', now() + interval '10 days', v_fuso) RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, ramos, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
  VALUES (pg_temp.id('dona_b'), ARRAY['barbearia'], 'Prova Celular B', 'prova-celular-b-' || pg_temp.id('dona_b'), 'pro', 'active',
          now() + interval '10 days', now() + interval '10 days', v_fuso) RETURNING id INTO v_b;
  INSERT INTO ids VALUES ('loja', v_loja), ('loja_b', v_b);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('bia'), 'professional'), (v_loja, pg_temp.id('caio'), 'professional'),
    (v_b, pg_temp.id('dona_b'), 'owner') ON CONFLICT DO NOTHING;
  -- 00:00 às 00:00 é o dia inteiro
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '00:00', false FROM generate_series(0, 6) AS d;
  FOREACH q IN ARRAY ARRAY['bia', 'caio'] LOOP
    INSERT INTO public.professionals (shop_id, name, user_id, active, commission_pct)
    VALUES (v_loja, q, pg_temp.id(q), true, 40) RETURNING id INTO v_x;
    INSERT INTO ids VALUES ('agenda_' || q, v_x);
  END LOOP;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active) VALUES (v_loja, 'Corte', 50, 30, true) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('corte', v_x);
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active) VALUES (v_loja, 'Só do Caio', 50, 30, true) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('do_caio', v_x);
  -- a Bia tem preço e duração próprios
  INSERT INTO public.professional_services (shop_id, professional_id, service_id, price, duration_minutes)
  VALUES (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('corte'), 70, 40);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, pg_temp.id('agenda_caio'), pg_temp.id('do_caio'));
  FOREACH q IN ARRAY ARRAY['ana', 'zeca'] LOOP
    INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, q, '119' || lpad((abs(hashtext(q)) % 100000000)::text, 8, '0')) RETURNING id INTO v_x;
    INSERT INTO ids VALUES (q, v_x);
  END LOOP;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_b, 'De outra', '11955551111') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('de_outra', v_x);
  -- a Ana já foi atendida pela Bia
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('corte'), pg_temp.id('ana'), v_agora - interval '10 days', v_agora - interval '10 days' + interval '40 minutes', 'completed', 70);
  -- quem saiu da equipe: a ficha dele continua ligada à conta e com atendimento, o vínculo não
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'ex', pg_temp.id('ex'), true) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('agenda_ex', v_x);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_x, pg_temp.id('corte'), pg_temp.id('zeca'), v_agora + interval '2 days', v_agora + interval '2 days 30 minutes', 'confirmed', 50);
  SET LOCAL session_replication_role = origin;
END $$;

-- os valores de fábrica, lidos como dono do banco: o authenticator não lê tabela
SELECT pg_temp.confere((SELECT profissional_pausa AND NOT profissional_folga AND profissional_atende_sem_hora FROM public.shops WHERE id = pg_temp.id('loja')), 'valores de fábrica') \g /dev/null
SET LOCAL SESSION AUTHORIZATION authenticator;

-- quem saiu da equipe não lê atendimento nenhum, nem os que foram dele
DO $$
DECLARE r text;
BEGIN
  r := pg_temp.como('ex', 'SELECT count(*)::text FROM public.appointments');
  PERFORM pg_temp.confere(r = '0', 'o ex-membro leu atendimentos: ' || r);
  r := pg_temp.como('ex', format('SELECT count(*)::text FROM public.client_names_for_my_appointments(ARRAY[%L]::uuid[])', pg_temp.id('zeca')));
  PERFORM pg_temp.confere(r = '0' OR r LIKE '42501:%', 'o ex-membro leu nome de cliente: ' || r);
  -- contraprova: quem está na equipe lê os seus
  r := pg_temp.como('bia', 'SELECT count(*)::text FROM public.appointments');
  PERFORM pg_temp.confere(r::integer > 0, 'contraprova: a Bia não leu os próprios');
END $$;

-- as chaves: de fábrica; só dona e sócia mudam; nem a tabela serve de atalho
DO $$
DECLARE q text; r text;
BEGIN
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'bia', 'cliente', 'estranho', 'ex', 'dona_b'] LOOP
    r := pg_temp.chaves(q, false, true, false);
    PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', q || ' mudou as chaves: ' || coalesce(r, 'nada'));
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.chaves('anonimo', false, true, false) LIKE '42501:%', 'anônimo mudou as chaves');
  FOREACH q IN ARRAY ARRAY['dona', 'socia'] LOOP
    PERFORM pg_temp.confere(pg_temp.chaves(q, NULL, NULL, NULL) = 'truefalsetrue', q || ' não leu pela função');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['gerente', 'admin', 'dona'] LOOP
    r := pg_temp.como(q, format('UPDATE public.shops SET profissional_folga = true WHERE id = %L RETURNING ''mudou''', pg_temp.id('loja')));
    -- a coluna não tem permissão de escrita pela API (003331)
    PERFORM pg_temp.confere(r IS NULL OR r LIKE '42501:%', q || ' mudou pela tabela: ' || r);
  END LOOP;
END $$;

-- pausa e folga
DO $$
DECLARE r text;
BEGIN
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', interval '1 day', interval '1 hour') = 'DESLIGADO', 'folga entrou desligada');
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', interval '0', interval '3 hours') = 'DESLIGADO', 'três horas hoje é folga');
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', interval '4 hours', interval '2 hours') = 'ok', 'duas horas hoje é pausa');
  PERFORM pg_temp.chaves('dona', false, NULL, NULL);
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', interval '8 hours', interval '30 minutes') = 'DESLIGADO', 'pausa entrou desligada');
  PERFORM pg_temp.chaves('dona', true, true, NULL);
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', interval '1 day', interval '1 day') = 'ok', 'folga ligada não entrou');
END $$;

-- atender agora: quem, o quê e em cima do quê
DO $$
DECLARE q text; r text;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'caio', 'cliente', 'estranho', 'ex', 'dona_b'] LOOP
    r := pg_temp.atender(q, 'agenda_bia', 'corte', NULL, 'Chegou');
    PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', q || ' atendeu na agenda da Bia: ' || r);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.atender('anonimo', 'agenda_bia', 'corte', NULL, 'Chegou') LIKE '42501:%', 'anônimo atendeu');
  PERFORM pg_temp.chaves('dona', NULL, NULL, false);
  PERFORM pg_temp.confere(pg_temp.atender('bia', 'agenda_bia', 'corte', NULL, 'Chegou') = 'DESLIGADO', 'atendeu com a chave desligada');
  PERFORM pg_temp.chaves('dona', NULL, NULL, true);
  PERFORM pg_temp.confere(pg_temp.atender('bia', 'agenda_bia', 'do_caio', NULL, 'Chegou') = 'SERVICO', 'serviço que não faz');
  PERFORM pg_temp.confere(pg_temp.atender('bia', 'agenda_bia', 'corte', 'zeca', NULL) = 'CLIENTE', 'ficha que ela nunca atendeu');
  PERFORM pg_temp.confere(pg_temp.atender('bia', 'agenda_bia', 'corte', 'de_outra', NULL) = 'CLIENTE', 'ficha de outro estabelecimento');
  PERFORM pg_temp.confere(pg_temp.atender('bia', 'agenda_bia', 'corte', 'ana', 'E o nome') = 'CLIENTE', 'ficha e nome juntos');
  PERFORM pg_temp.confere(pg_temp.atender('bia', 'agenda_bia', 'corte', NULL, '  ') = 'CLIENTE', 'sem ninguém');
  PERFORM pg_temp.confere(pg_temp.atender('bia', 'agenda_bia', 'corte', NULL, 'Chegou') = 'ok', 'não atendeu');
  PERFORM pg_temp.confere(pg_temp.atender('bia', 'agenda_bia', 'corte', NULL, 'Chegou') = 'OCUPADO/0', 'o toque duplo criou dois');
END $$;
RESET SESSION AUTHORIZATION;

DO $$
DECLARE a public.appointments%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE atendido_nome = 'Chegou';
  PERFORM pg_temp.confere(a.status = 'confirmed' AND a.checked_in_at IS NOT NULL AND a.client_id IS NULL, 'como entrou');
  PERFORM pg_temp.confere(a.price = 70 AND a.ends_at - a.starts_at = interval '40 minutes', 'preço e duração da Bia');
  INSERT INTO ids VALUES ('chegou', a.id);
END $$;

-- o horário ocupado adiante: diz quanto há livre
DELETE FROM public.appointments WHERE id = pg_temp.id('chegou');
INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, reason)
VALUES (pg_temp.id('loja'), pg_temp.id('agenda_bia'), date_trunc('minute', now()) + interval '10 minutes', date_trunc('minute', now()) + interval '1 hour', 'gcal:x');
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r text;
BEGIN
  r := pg_temp.atender('bia', 'agenda_bia', 'corte', NULL, 'Chegou');
  PERFORM pg_temp.confere(r IN ('OCUPADO/10', 'OCUPADO/9'), 'o Google não segurou: ' || r);
END $$;
RESET SESSION AUTHORIZATION;
DELETE FROM public.barber_schedule_blocks WHERE shop_id = pg_temp.id('loja') AND reason = 'gcal:x';

-- uma reserva sendo paga: nem a pausa nem o atendimento passam por cima
INSERT INTO public.appointment_holds (shop_id, professional_id, held_by, starts_at, ends_at, expires_at)
VALUES (pg_temp.id('loja'), pg_temp.id('agenda_bia'), pg_temp.id('cliente'), date_trunc('minute', now()) + interval '1 minute', date_trunc('minute', now()) + interval '50 minutes', now() + interval '10 minutes');
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', interval '2 minutes', interval '30 minutes') = 'RESERVA_EM_ANDAMENTO', 'a pausa passou por cima do pagamento');
  PERFORM pg_temp.confere(pg_temp.atender('bia', 'agenda_bia', 'corte', NULL, 'Chegou') LIKE 'OCUPADO/%', 'atendeu por cima do pagamento');
END $$;
RESET SESSION AUTHORIZATION;
DELETE FROM public.appointment_holds WHERE shop_id = pg_temp.id('loja');

-- folga só sem ninguém marcado; a pausa passa e o cliente continua marcado
SET LOCAL session_replication_role = replica;
INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
VALUES (pg_temp.id('loja'), pg_temp.id('agenda_caio'), pg_temp.id('do_caio'), pg_temp.id('ana'), date_trunc('minute', now()) + interval '30 minutes', date_trunc('minute', now()) + interval '1 hour', 'confirmed', 50);
SET LOCAL session_replication_role = origin;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.bloquear('caio', 'agenda_caio', interval '0', interval '3 hours') = 'OCUPADO', 'folga por cima de quem está marcado');
  PERFORM pg_temp.confere(pg_temp.bloquear('caio', 'agenda_caio', interval '0', interval '1 hour') = 'ok', 'pausa não passou');
END $$;

-- a contagem de quem ficou embaixo: a equipe vê, os demais não recebem linha
DO $$
DECLARE q text; r text;
  v_sql text := format('SELECT coalesce(sum(marcados), 0)::text || ''/'' || count(*)::text FROM public.brizu_marcados_sob_bloqueios_da_equipe(%L)', pg_temp.id('loja'));
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao'] LOOP
    r := pg_temp.como(q, v_sql);
    PERFORM pg_temp.confere(split_part(r, '/', 1)::integer >= 1, q || ' não viu quem ficou embaixo: ' || r);
  END LOOP;
  FOREACH q IN ARRAY ARRAY['bia', 'caio', 'cliente', 'estranho', 'ex', 'dona_b'] LOOP
    r := pg_temp.como(q, v_sql);
    PERFORM pg_temp.confere(r = '0/0', q || ' viu a contagem: ' || r);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.como('anonimo', v_sql) LIKE '42501:%', 'o anônimo executou a contagem');
END $$;

-- a porta geral recusa o profissional; a equipe continua
RESET SESSION AUTHORIZATION;
DO $$
DECLARE r record; v_ini timestamptz := date_trunc('hour', now()) + interval '5 days';
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT * INTO r FROM public.book_appointment_admin_authorized(pg_temp.id('bia'), pg_temp.id('loja'), pg_temp.id('agenda_bia'),
    pg_temp.id('corte'), pg_temp.id('ana'), v_ini, v_ini + interval '40 minutes', 70);
  PERFORM pg_temp.confere(r.ok IS FALSE AND r.error = 'forbidden', 'o profissional marcou pela porta geral: ' || coalesce(r.error, 'ok'));
  SELECT * INTO r FROM public.book_appointment_admin_authorized(pg_temp.id('recepcao'), pg_temp.id('loja'), pg_temp.id('agenda_bia'),
    pg_temp.id('corte'), pg_temp.id('ana'), v_ini, v_ini + interval '40 minutes', 70);
  PERFORM pg_temp.confere(r.ok, 'a recepção não marcou: ' || coalesce(r.error, ''));
  PERFORM set_config('request.jwt.claims', '', true);
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r text;
BEGIN
  r := pg_temp.como('bia', format('SELECT r ->> ''code'' FROM public.brizu_agendar_com_pacote(%L, %L, %L, %L, now() + interval ''6 days'', now() + interval ''6 days 40 minutes'', gen_random_uuid()) AS r',
    pg_temp.id('loja'), pg_temp.id('agenda_bia'), pg_temp.id('corte'), pg_temp.id('ana')));
  PERFORM pg_temp.confere(r = 'NAO_AUTORIZADO', 'o profissional marcou com pacote: ' || coalesce(r, 'ok'));
END $$;
RESET SESSION AUTHORIZATION;

-- decisão 11: sem ficha, conclui, gera comissão e abre comanda
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.atender('bia', 'agenda_bia', 'corte', NULL, 'Sem ficha') = 'ok', 'não atendeu sem ficha');
END $$;
RESET SESSION AUTHORIZATION;
DO $$
DECLARE v_id uuid; r text;
BEGIN
  SELECT id INTO v_id FROM public.appointments WHERE atendido_nome = 'Sem ficha';
  PERFORM public.complete_appointment_with_consumption(v_id, pg_temp.id('bia'));
  PERFORM pg_temp.confere((SELECT status = 'completed' FROM public.appointments WHERE id = v_id), 'não concluiu');
  PERFORM pg_temp.confere((SELECT amount = 28 FROM public.commissions WHERE appointment_id = v_id), 'comissão de 40% sobre 70');
  r := pg_temp.como('recepcao', format('SELECT ok::text FROM public.brizu_abrir_comanda_do_atendimento(%L, %L)', pg_temp.id('loja'), v_id));
  PERFORM pg_temp.confere(r = 'true', 'não abriu a comanda sem cliente: ' || coalesce(r, 'nada'));
END $$;

-- com a permissão dada por engano, o gatilho ainda recusa
GRANT UPDATE (profissional_folga) ON public.shops TO authenticated;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r text;
BEGIN
  r := pg_temp.como('dona', format('UPDATE public.shops SET profissional_folga = false WHERE id = %L RETURNING ''mudou''', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = '42501:chave_so_por_funcao', 'o gatilho não recusou: ' || coalesce(r, 'nada'));
END $$;
RESET SESSION AUTHORIZATION;
-- CONTRAPROVA: sem o gatilho, a chave mudaria pela tabela
DROP TRIGGER brizu_chaves_do_profissional_pela_api ON public.shops;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r text;
BEGIN
  r := pg_temp.como('dona', format('UPDATE public.shops SET profissional_folga = false WHERE id = %L RETURNING ''mudou''', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = 'mudou', 'contraprova: sem o gatilho a dona mudaria pela tabela: ' || coalesce(r, 'nada'));
END $$;
RESET SESSION AUTHORIZATION;

ROLLBACK;
