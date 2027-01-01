-- 3473 (item 1.213): ausência do profissional. Pela API de verdade (sessão authenticator com o JWT de cada pessoa), numa transação
-- que DESFAZ tudo (ROLLBACK).
--   o ATAQUE falha: ninguém avisa ausência na agenda de colega; só a gestão aprova, e ninguém aprova a própria (salvo dona e sócia);
--     o motivo não chega a colega, recepção nem cliente; a falta de quem não vem é recusada;
--   desfeita a ausência, a agenda reabre e a falta volta.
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
    INSERT INTO auth.users (id, email) VALUES (pg_temp.id(q), 'prova-ausencia-' || pg_temp.id(q) || '@teste.invalid');
  END LOOP;
  INSERT INTO public.shops (owner_id, ramos, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
  VALUES (pg_temp.id('dona'), ARRAY['barbearia'], 'Prova Ausência', 'prova-ausencia-' || pg_temp.id('dona'), 'pro', 'active',
          now() + interval '10 days', now() + interval '10 days', v_fuso) RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, ramos, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
  VALUES (pg_temp.id('dona_b'), ARRAY['barbearia'], 'Prova Ausência B', 'prova-ausencia-b-' || pg_temp.id('dona_b'), 'pro', 'active',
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

-- a gerente também atende; há um horário da Bia daqui a uma hora e outro em dez dias
SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (pg_temp.id('loja'), 'gerente', pg_temp.id('gerente'), true);
INSERT INTO ids SELECT 'agenda_gerente', id FROM public.professionals WHERE user_id = pg_temp.id('gerente');
INSERT INTO ids VALUES ('hoje', gen_random_uuid()), ('depois', gen_random_uuid());
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
SELECT pg_temp.id(x.nome), pg_temp.id('loja'), pg_temp.id('agenda_bia'), pg_temp.id('corte'), pg_temp.id('ana'),
       date_trunc('minute', now()) + x.em, date_trunc('minute', now()) + x.em + interval '40 minutes', 'confirmed', 70
  FROM (VALUES ('hoje', interval '1 hour'), ('depois', interval '10 days')) AS x(nome, em);
SET LOCAL session_replication_role = origin;

-- a chamada devolve 'ok', o código, ou o erro de permissão
CREATE FUNCTION pg_temp.r(_quem text, _chamada text, _campo text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT coalesce(r ->> ''code'', %s) FROM %s AS r',
    CASE WHEN _campo IS NULL THEN '''ok''' ELSE format('r ->> %L', _campo) END, _chamada))
$f$;
CREATE FUNCTION pg_temp.ausencia(_quem text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_ausencias_do_estabelecimento(%L)::text', pg_temp.id('loja')))::jsonb
$f$;
CREATE FUNCTION pg_temp.falta(_quem text, _horario text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.r(_quem, format('public.brizu_mudar_status_atendimento(%L, ''no_show'')', pg_temp.id(_horario)))
$f$;
CREATE FUNCTION pg_temp.folga(_quem text, _agenda text, _de interval, _ate interval, _campo text DEFAULT 'aprovada') RETURNS text
LANGUAGE sql AS $f$
  SELECT pg_temp.r(_quem, format('public.brizu_pedir_folga(%L, %L, %L)', pg_temp.id(_agenda),
    date_trunc('minute', now()) + _de, date_trunc('minute', now()) + _ate), _campo)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.r(text, text, text), pg_temp.ausencia(text), pg_temp.falta(text, text),
  pg_temp.folga(text, text, interval, interval, text) TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;

DO $$
DECLARE q text; r text; v jsonb; v_nao text;
BEGIN
  v_nao := format('public.brizu_nao_vou_hoje(%L, ''febre'')', pg_temp.id('agenda_bia'));
  FOREACH q IN ARRAY ARRAY['caio', 'cliente', 'estranho', 'ex', 'dona_b'] LOOP
    r := pg_temp.r(q, v_nao);
    PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', q || ' avisou ausência pela Bia: ' || coalesce(r, 'nada'));
  END LOOP;
  r := pg_temp.r('ex', format('public.brizu_nao_vou_hoje(%L)', pg_temp.id('agenda_ex')));
  PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', 'o ex-membro avisou a própria ausência: ' || coalesce(r, 'nada'));
  PERFORM pg_temp.confere(pg_temp.r('anonimo', v_nao) LIKE '42501:%', 'anônimo avisou ausência');

  PERFORM pg_temp.confere(pg_temp.r('bia', v_nao, 'marcados') = '1', 'a Bia não fechou o dia com 1 horário');
  PERFORM pg_temp.confere(pg_temp.r('bia', v_nao, 'idempotente') = 'true', 'o segundo toque criou outra ausência');
  PERFORM pg_temp.confere(pg_temp.falta('recepcao', 'hoje') = 'PROFISSIONAL_AUSENTE', 'falta de cliente de quem não veio');
  PERFORM pg_temp.confere(pg_temp.falta('dona', 'hoje') = 'PROFISSIONAL_AUSENTE', 'a dona marcou a falta');
  PERFORM pg_temp.confere(pg_temp.como('dona', format('SELECT public.brizu_horarios_de_ausentes(ARRAY[%L]::uuid[])::text',
    pg_temp.id('hoje'))) LIKE '42501:%', 'a rotina do servidor abriu para a sessão');

  -- o motivo é da gestão e de quem avisou
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'bia'] LOOP
    v := pg_temp.ausencia(q);
    PERFORM pg_temp.confere(v -> 0 ->> 'motivo' = 'febre', q || ' não leu o motivo: ' || v::text);
  END LOOP;
  v := pg_temp.ausencia('recepcao');
  PERFORM pg_temp.confere(jsonb_array_length(v) = 1 AND v -> 0 ->> 'motivo' IS NULL, 'a recepção leu o motivo: ' || v::text);
  FOREACH q IN ARRAY ARRAY['caio', 'cliente', 'estranho', 'ex', 'dona_b'] LOOP
    PERFORM pg_temp.confere(pg_temp.ausencia(q) = '[]'::jsonb, q || ' viu a ausência da Bia');
  END LOOP;

  r := format('public.brizu_desfazer_ausencia(%L)', pg_temp.ausencia('dona') -> 0 ->> 'id');
  FOREACH q IN ARRAY ARRAY['recepcao', 'bia', 'caio', 'estranho', 'dona_b'] LOOP
    PERFORM pg_temp.confere(pg_temp.r(q, r) = 'NAO_ENCONTRADO', q || ' desfez a ausência');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.r('gerente', r) = 'ok', 'a gerência não desfez');
  PERFORM pg_temp.confere(pg_temp.ausencia('dona') = '[]'::jsonb, 'a ausência desfeita continua na lista');
  -- contraprova: sem ausência, a falta volta
  PERFORM pg_temp.confere(pg_temp.falta('recepcao', 'hoje') = 'ok', 'contraprova: desfeita, a falta não voltou');
  -- a recepção registra a de hoje por outra pessoa
  PERFORM pg_temp.confere(pg_temp.r('recepcao', format('public.brizu_nao_vou_hoje(%L)', pg_temp.id('agenda_caio'))) = 'ok',
    'a recepção não registrou pelo Caio');
END $$;

DO $$
DECLARE q text; r text;
BEGIN
  PERFORM pg_temp.confere(pg_temp.folga('recepcao', 'agenda_bia', '5 days', '6 days') = 'SEM_PERMISSAO', 'a recepção pediu folga pela Bia');
  PERFORM pg_temp.confere(pg_temp.folga('caio', 'agenda_bia', '5 days', '6 days') = 'SEM_PERMISSAO', 'o Caio pediu folga pela Bia');
  -- chave desligada: vira pedido, e a agenda continua aberta
  PERFORM pg_temp.confere(pg_temp.folga('bia', 'agenda_bia', '9 days', '11 days') = 'false', 'o pedido saiu aprovado');
  PERFORM pg_temp.confere(pg_temp.folga('bia', 'agenda_bia', '10 days', '12 days') = 'JA_EXISTE', 'pedido em dobro');
  PERFORM pg_temp.confere(pg_temp.falta('dona', 'depois') = 'ok', 'contraprova: pedido sem aprovação recusou a falta');
  r := format('public.brizu_decidir_folga(%L, true)', pg_temp.ausencia('bia') -> 0 ->> 'id');
  FOREACH q IN ARRAY ARRAY['recepcao', 'bia', 'caio', 'estranho', 'dona_b'] LOOP
    PERFORM pg_temp.confere(pg_temp.r(q, r) = 'NAO_ENCONTRADO', q || ' aprovou a folga');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.r('gerente', r) = 'ok', 'a gerência não aprovou');
  PERFORM pg_temp.confere(pg_temp.r('gerente', r) = 'JA_DECIDIDA', 'aprovou duas vezes');

  -- ninguém aprova a própria, salvo dona e sócia
  PERFORM pg_temp.confere(pg_temp.folga('gerente', 'agenda_gerente', '20 days', '21 days') = 'false', 'a gerente se aprovou ao pedir');
  r := format('public.brizu_decidir_folga(%L, true)',
    (SELECT x ->> 'id' FROM jsonb_array_elements(pg_temp.ausencia('gerente')) AS x WHERE x ->> 'profissional' = 'gerente'));
  PERFORM pg_temp.confere(pg_temp.r('gerente', r) = 'A_PROPRIA', 'a gerente aprovou a própria folga');
  PERFORM pg_temp.confere(pg_temp.r('dona', r) = 'ok', 'a dona não aprovou a da gerente');

  -- chave ligada: só em período vazio
  PERFORM pg_temp.confere(pg_temp.chaves('dona', NULL, true, NULL) = 'truetruetrue', 'a dona não ligou a folga');
  PERFORM pg_temp.confere(pg_temp.folga('bia', 'agenda_bia', '30 days', '31 days') = 'true', 'período vazio não saiu aprovado');
END $$;

-- quem trabalhou mais cedo e saiu: a falta do cliente de antes continua podendo ser marcada
RESET SESSION AUTHORIZATION;
SET LOCAL session_replication_role = replica;
INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (pg_temp.id('loja'), 'recepcao', pg_temp.id('recepcao'), true);
INSERT INTO ids SELECT 'agenda_rec', id FROM public.professionals WHERE user_id = pg_temp.id('recepcao');
INSERT INTO ids VALUES ('feito', gen_random_uuid()), ('nao_veio', gen_random_uuid());
INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
SELECT pg_temp.id(x.nome), pg_temp.id('loja'), pg_temp.id('agenda_rec'), pg_temp.id('corte'), pg_temp.id('ana'),
       date_trunc('minute', now()) - x.ha, date_trunc('minute', now()) - x.ha + interval '40 minutes', x.situacao::public.appointment_status, 70
  FROM (VALUES ('feito', interval '3 hours', 'completed'), ('nao_veio', interval '2 hours', 'confirmed')) AS x(nome, ha, situacao);
SET LOCAL session_replication_role = origin;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.r('recepcao', format('public.brizu_nao_vou_hoje(%L)', pg_temp.id('agenda_rec'))) = 'ok', 'não fechou o resto do dia');
  PERFORM pg_temp.confere(pg_temp.falta('dona', 'nao_veio') = 'ok', 'quem trabalhou mais cedo perdeu a falta de antes');
END $$;

-- tirar o bloqueio na agenda é desfazer
RESET SESSION AUTHORIZATION;
DELETE FROM public.barber_schedule_blocks WHERE professional_id = pg_temp.id('agenda_bia');
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.ausencia('dona')) AS x
    WHERE x ->> 'profissional' = 'bia' AND x ->> 'situacao' = 'ativa'), 'ausência sem bloqueio continua ativa');
END $$;
RESET SESSION AUTHORIZATION;

ROLLBACK;
