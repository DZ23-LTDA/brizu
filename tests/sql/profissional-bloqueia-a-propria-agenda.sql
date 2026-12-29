-- O profissional bloqueia a própria agenda (migração 20261124003416, R62 A1), pela API de verdade: sessão authenticator
-- com o papel e o JWT de cada pessoa (por isso roda como supabase_admin; ver scripts/test-db-local.mjs).
--   o ATAQUE falha: profissional não bloqueia nem libera agenda de colega, do estabelecimento ou de outra loja, não lê
--     os marcados de colega, não remove o que a gestão ou o Google lançou, e ninguém forja a marca pela tabela;
--   o bloqueio fecha o horário de verdade (book_appointment_admin recusa) e não mexe em quem já estava marcado;
--   plano vencido não lança e ainda remove; cadastro inativo não lança;
--   a gestão conta o que a equipe lançou, menos o que ela mesma lançou; os demais veem zero.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- roda um SQL que devolve um texto como a pessoa (ou anônimo); recusa vira o motivo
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
-- bloqueia a agenda de _de quem por duas horas, daqui a _dias; devolve o code ou 'ok' e quantos ficaram embaixo
CREATE FUNCTION pg_temp.bloquear(_quem text, _de text, _dias integer, _titulo text DEFAULT 'Folga', _detalhe text DEFAULT NULL)
RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format(
    'SELECT coalesce(r ->> ''code'', ''ok'' || (r #>> ''{marcados,total}'')) FROM public.brizu_bloquear_minha_agenda(%L, %L, %L, %L, %L) AS r',
    pg_temp.id(_de), date_trunc('hour', now()) + make_interval(days => _dias),
    date_trunc('hour', now()) + make_interval(days => _dias, hours => 2), _titulo, _detalhe))
$f$;
CREATE FUNCTION pg_temp.liberar(_quem text, _bloqueio text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT coalesce(r ->> ''code'', ''ok'') FROM public.brizu_desbloquear_minha_agenda(%L) AS r', pg_temp.id(_bloqueio)))
$f$;
CREATE FUNCTION pg_temp.a_ver(_quem text, _loja text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_bloqueios_da_equipe_a_ver(%L)::text', pg_temp.id(_loja)))
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text), pg_temp.como(text, text),
  pg_temp.bloquear(text, text, integer, text, text), pg_temp.liberar(text, text), pg_temp.a_ver(text, text) TO PUBLIC;

DO $$
DECLARE
  v_loja uuid; v_loja_b uuid; v_ro uuid; v_x uuid; q text; v_hora timestamptz := date_trunc('hour', now());
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'gerente', 'recepcao', 'bia', 'caio', 'inativa', 'dona_b', 'prof_b'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email) VALUES (pg_temp.id(q), 'prova-minha-agenda-' || pg_temp.id(q) || '@teste.invalid');
  END LOOP;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Agenda A', 'prova-agenda-a-' || pg_temp.id('dona'), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Agenda B', 'prova-agenda-b-' || pg_temp.id('dona_b'), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Agenda RO', 'prova-agenda-ro-' || pg_temp.id('dona'), now() - interval '60 days', 'America/Sao_Paulo')
  RETURNING id INTO v_ro;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('gerente'), 'manager'),
    (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('bia'), 'professional'),
    (v_loja, pg_temp.id('caio'), 'professional'), (v_loja, pg_temp.id('inativa'), 'professional'),
    (v_loja_b, pg_temp.id('dona_b'), 'owner'), (v_loja_b, pg_temp.id('prof_b'), 'professional'),
    (v_ro, pg_temp.id('dona'), 'owner'), (v_ro, pg_temp.id('bia'), 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO ids VALUES ('loja', v_loja), ('loja_b', v_loja_b), ('loja_ro', v_ro);
  -- aqui tudo é folga (dias à frente): a chave que a 3464 traz desligada
  UPDATE public.shops SET profissional_folga = true WHERE id IN (v_loja, v_ro);
  -- a gerente também atende
  FOREACH q IN ARRAY ARRAY['bia', 'caio', 'inativa', 'gerente'] LOOP
    INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, q, pg_temp.id(q), q <> 'inativa') RETURNING id INTO v_x;
    INSERT INTO ids VALUES ('agenda_' || q, v_x);
  END LOOP;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja_b, 'De outra', pg_temp.id('prof_b')) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('agenda_prof_b', v_x);
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_ro, 'Bia', pg_temp.id('bia')) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('agenda_ro', v_x);
  INSERT INTO public.services (shop_id, name) VALUES (v_loja, 'Atendimento') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('servico', v_x);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Ana', '11933330002') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('ana', v_x);
  -- a Bia já tem um marcado no dia 3; a mesma pessoa cancelou outro, que não conta
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('servico'), pg_temp.id('ana'), v_hora + interval '3 days', v_hora + interval '3 days 30 minutes', 'confirmed', 50)
  RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('marcado', v_x);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('servico'), pg_temp.id('ana'), v_hora + interval '3 days 1 hour', v_hora + interval '3 days 90 minutes', 'canceled', 50);
  -- o que a gestão e o Google fecharam na agenda da Bia, um dela que já acabou, um do Caio e um dela com o plano vencido
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, reason, pelo_profissional) VALUES
    (v_loja, pg_temp.id('agenda_bia'), v_hora + interval '50 days', v_hora + interval '51 days', 'da gestão', NULL, false),
    (v_loja, pg_temp.id('agenda_bia'), v_hora + interval '52 days', v_hora + interval '53 days', 'do google', 'gcal:evt', false),
    (v_loja, pg_temp.id('agenda_bia'), v_hora - interval '5 days', v_hora - interval '4 days', 'acabado', NULL, true),
    (v_loja, pg_temp.id('agenda_caio'), v_hora + interval '50 days', v_hora + interval '51 days', 'do caio', NULL, true),
    (v_ro, pg_temp.id('agenda_ro'), v_hora + interval '50 days', v_hora + interval '51 days', 'do vencido', NULL, true);
  INSERT INTO ids SELECT b.title, b.id FROM public.barber_schedule_blocks AS b
   WHERE b.shop_id IN (v_loja, v_ro) AND b.title IN ('da gestão', 'do google', 'acabado', 'do caio', 'do vencido');
  SET LOCAL session_replication_role = origin;
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- o ataque: agenda que não é da pessoa
DO $$
DECLARE q text; r text;
BEGIN
  FOREACH q IN ARRAY ARRAY['agenda_caio', 'agenda_prof_b'] LOOP
    r := pg_temp.bloquear('bia', q, 5);
    PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', 'profissional bloqueou a ' || q || ': ' || r);
    r := pg_temp.como('bia', format('SELECT public.brizu_meus_marcados_no_periodo(%L, now(), now() + interval ''30 days'')::text', pg_temp.id(q)));
    PERFORM pg_temp.confere(r LIKE '42501:%', 'profissional leu os marcados da ' || q || ': ' || r);
  END LOOP;
  -- sem dizer de quem (seria o estabelecimento inteiro)
  r := pg_temp.como('bia', 'SELECT r ->> ''code'' FROM public.brizu_bloquear_minha_agenda(NULL, now(), now() + interval ''1 day'', ''Folga'') AS r');
  PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', 'bloqueou sem agenda: ' || coalesce(r, 'nada'));
  -- por aqui nem a gestão mexe na agenda dos outros: o caminho dela é brizu_criar_bloqueio
  FOREACH q IN ARRAY ARRAY['dona', 'gerente', 'recepcao', 'caio', 'dona_b', 'prof_b'] LOOP
    r := pg_temp.bloquear(q, 'agenda_bia', 5);
    PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', q || ' bloqueou a agenda da Bia: ' || r);
    r := pg_temp.como(q, format('SELECT public.brizu_meus_marcados_no_periodo(%L, now(), now() + interval ''30 days'')::text', pg_temp.id('agenda_bia')));
    PERFORM pg_temp.confere(r LIKE '42501:%', q || ' leu os marcados da Bia: ' || r);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.bloquear('anonimo', 'agenda_bia', 5) LIKE '42501:%', 'anônimo bloqueou');
  PERFORM pg_temp.confere(pg_temp.liberar('anonimo', 'do caio') LIKE '42501:%', 'anônimo liberou');
  PERFORM pg_temp.confere(pg_temp.a_ver('anonimo', 'loja') LIKE '42501:%', 'anônimo contou os bloqueios');
  PERFORM pg_temp.confere(pg_temp.bloquear('inativa', 'agenda_inativa', 5) = 'SEM_PERMISSAO', 'cadastro inativo bloqueou');
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_ro', 5) = 'SOMENTE_LEITURA', 'plano vencido bloqueou');
END $$;

-- a própria agenda
DO $$
DECLARE r text; q text; ini text := quote_literal(date_trunc('hour', now()) + interval '3 days');
BEGIN
  r := pg_temp.como('bia', format('SELECT (r ->> ''total'') || (r #>> ''{atendimentos,0,cliente}'') || (r #> ''{atendimentos,0}'' ? ''phone'')::text FROM public.brizu_meus_marcados_no_periodo(%L, %s, %s::timestamptz + interval ''2 hours'') AS r', pg_temp.id('agenda_bia'), ini, ini));
  PERFORM pg_temp.confere(r = '1Anafalse', 'a prévia da própria agenda: ' || coalesce(r, 'nada'));
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', 3) = 'OCUPADO', 'folga por cima de quem está marcado');
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', 4, 'Outro', 'médico') = 'ok0', 'não bloqueou o dia livre');
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', 4, 'Folga') = 'JA_EXISTE', 'o mesmo período entrou duas vezes');
  PERFORM pg_temp.confere(pg_temp.bloquear('gerente', 'agenda_gerente', 3) = 'ok0', 'a gerente que atende não bloqueou a própria');
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', 7, '  ') = 'TEXTO', 'motivo vazio entrou');
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', 7, 'X', ' GCAL: abc') = 'TEXTO', 'marca do Google entrou');
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', 7, 'Feriado: X') = 'TEXTO', 'marca do feriado entrou no título');
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', -2) = 'PERIODO', 'período passado entrou');
  FOREACH q IN ARRAY ARRAY['now() + interval ''1 day'', now() + interval ''1 day''', 'NULL, now() + interval ''1 day''',
                           'now(), NULL', 'now(), now() + interval ''400 days'''] LOOP
    r := pg_temp.como('bia', format('SELECT r ->> ''code'' FROM public.brizu_bloquear_minha_agenda(%L, %s, ''X'') AS r', pg_temp.id('agenda_bia'), q));
    PERFORM pg_temp.confere(r = 'PERIODO', 'período ruim entrou: ' || q || ' = ' || coalesce(r, 'ok'));
  END LOOP;
END $$;
RESET SESSION AUTHORIZATION;

-- gravou o que devia, não mexeu no atendimento, e o horário fechou
DO $$
DECLARE r record; v_ini timestamptz := date_trunc('hour', now()) + interval '4 days 1 hour';
BEGIN
  -- a porta geral, chamada pelo servidor
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  INSERT INTO ids SELECT 'da bia', b.id FROM public.barber_schedule_blocks AS b
   WHERE b.professional_id = pg_temp.id('agenda_bia') AND b.title = 'Outro' AND b.reason = 'médico' AND b.pelo_profissional
     AND b.shop_id = pg_temp.id('loja') AND b.serie_id IS NULL;
  PERFORM pg_temp.confere(pg_temp.id('da bia') IS NOT NULL, 'o bloqueio não ficou com o motivo e a marca');
  PERFORM pg_temp.confere((SELECT status = 'confirmed' FROM public.appointments WHERE id = pg_temp.id('marcado')), 'o atendimento marcado mudou');
  SELECT * INTO r FROM public.book_appointment_admin(pg_temp.id('loja'), pg_temp.id('agenda_bia'), pg_temp.id('servico'),
    pg_temp.id('ana'), v_ini, v_ini + interval '30 minutes', 50, NULL, true, true);
  PERFORM pg_temp.confere(r.ok IS FALSE AND r.error = 'blocked', 'reservaram no horário bloqueado, ou a recusa foi outra: ' || coalesce(r.error, 'nenhuma'));
  SELECT * INTO r FROM public.book_appointment_admin(pg_temp.id('loja'), pg_temp.id('agenda_caio'), pg_temp.id('servico'),
    pg_temp.id('ana'), v_ini, v_ini + interval '30 minutes', 50, NULL, true, true);
  PERFORM pg_temp.confere(r.ok, 'o bloqueio da Bia fechou a agenda do Caio: ' || coalesce(r.error, ''));
  PERFORM set_config('request.jwt.claims', '', true);
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;
-- o aviso da gestão: a dona conta o da Bia, o do Caio e o da gerente; a gerente não conta o dela; os demais, zero
DO $$
DECLARE q text;
BEGIN
  PERFORM pg_temp.confere(pg_temp.a_ver('dona', 'loja') = '3', 'a dona conta ' || pg_temp.a_ver('dona', 'loja'));
  PERFORM pg_temp.confere(pg_temp.a_ver('gerente', 'loja') = '2', 'a gerente conta ' || pg_temp.a_ver('gerente', 'loja'));
  FOREACH q IN ARRAY ARRAY['recepcao', 'bia', 'caio', 'dona_b', 'prof_b'] LOOP
    PERFORM pg_temp.confere(pg_temp.a_ver(q, 'loja') = '0', q || ' conta os bloqueios da equipe');
  END LOOP;
  -- a tela do profissional lê direto da tabela o que ele lançou
  PERFORM pg_temp.confere(pg_temp.como('bia', format('SELECT count(*)::text FROM public.barber_schedule_blocks WHERE professional_id = %L AND pelo_profissional AND ends_at > now()', pg_temp.id('agenda_bia'))) = '1', 'o profissional não lê o próprio bloqueio');
  -- e lê o motivo
  PERFORM pg_temp.confere(pg_temp.como('gerente', format('SELECT reason FROM public.barber_schedule_blocks WHERE id = %L', pg_temp.id('da bia'))) = 'médico', 'a gerência não lê o motivo');
END $$;

-- remover: só o que ele lançou e ainda vale
DO $$
DECLARE q text; r text;
BEGIN
  FOREACH q IN ARRAY ARRAY['da gestão', 'do google', 'acabado', 'do caio'] LOOP
    r := pg_temp.liberar('bia', q);
    PERFORM pg_temp.confere(r = 'NAO_ENCONTRADO', 'a Bia removeu o ' || q || ': ' || r);
  END LOOP;
  FOREACH q IN ARRAY ARRAY['caio', 'gerente', 'recepcao', 'prof_b'] LOOP
    r := pg_temp.liberar(q, 'da bia');
    PERFORM pg_temp.confere(r = 'NAO_ENCONTRADO', q || ' removeu o da Bia por aqui: ' || r);
  END LOOP;
  -- direto na tabela, o profissional continua sem gravar nem apagar, nem o dele
  r := pg_temp.como('bia', format('WITH d AS (DELETE FROM public.barber_schedule_blocks WHERE shop_id = %L RETURNING 1) SELECT count(*)::text FROM d', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = '0' OR r LIKE '42501:%', 'o profissional apagou pela tabela: ' || r);
  PERFORM pg_temp.confere(pg_temp.liberar('bia', 'do vencido') = 'ok', 'com o plano vencido não removeu o dele');
  PERFORM pg_temp.confere(pg_temp.liberar('bia', 'da bia') = 'ok', 'não removeu o próprio');
  PERFORM pg_temp.confere(pg_temp.liberar('bia', 'da bia') = 'NAO_ENCONTRADO', 'removeu duas vezes');
  PERFORM pg_temp.confere(pg_temp.bloquear('bia', 'agenda_bia', 4) = 'ok0', 'não bloqueou de novo depois de remover');
END $$;

-- a marca é só da rotina: pela tabela nem a gestão a põe, tira ou passa o bloqueio para outra pessoa; remover ela pode
DO $$
DECLARE r text; alvo text;
BEGIN
  r := pg_temp.como('gerente', format('INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, pelo_profissional) VALUES (%L, %L, now(), now() + interval ''1 day'', true) RETURNING ''gravou''', pg_temp.id('loja'), pg_temp.id('agenda_bia')));
  PERFORM pg_temp.confere(r = '42501:lancado_pelo_profissional', 'forjou a marca: ' || coalesce(r, 'nada'));
  r := pg_temp.como('gerente', format('UPDATE public.barber_schedule_blocks SET pelo_profissional = true WHERE id = %L RETURNING ''mudou''', pg_temp.id('da gestão')));
  PERFORM pg_temp.confere(r = '42501:lancado_pelo_profissional', 'pôs a marca: ' || coalesce(r, 'nada'));
  FOREACH alvo IN ARRAY ARRAY['pelo_profissional = false', format('professional_id = %L', pg_temp.id('agenda_bia')), 'reason = ''outro texto'''] LOOP
    r := pg_temp.como('gerente', format('UPDATE public.barber_schedule_blocks SET %s WHERE id = %L RETURNING ''mudou''', alvo, pg_temp.id('do caio')));
    PERFORM pg_temp.confere(r = '42501:lancado_pelo_profissional', 'mudou o do Caio (' || alvo || '): ' || coalesce(r, 'nada'));
  END LOOP;
  r := pg_temp.como('gerente', format('DELETE FROM public.barber_schedule_blocks WHERE id = %L RETURNING ''removeu''', pg_temp.id('do caio')));
  PERFORM pg_temp.confere(r = 'removeu', 'a gerência não removeu o do Caio: ' || coalesce(r, 'nada'));
END $$;
RESET SESSION AUTHORIZATION;

-- o teto: 100 em aberto por agenda
INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, pelo_profissional)
SELECT pg_temp.id('loja'), pg_temp.id('agenda_caio'), now() + make_interval(days => 100 + n), now() + make_interval(days => 101 + n), true
  FROM generate_series(1, 99) AS n;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.bloquear('caio', 'agenda_caio', 60) = 'ok0', 'o centésimo não entrou');
  PERFORM pg_temp.confere(pg_temp.bloquear('caio', 'agenda_caio', 61) = 'LIMITE', 'passou do teto');
END $$;
RESET SESSION AUTHORIZATION;

-- CONTRAPROVA: sem a conferência de quem é o dono da agenda, o ataque passaria
CREATE OR REPLACE FUNCTION public.owns_professional_record(_professional_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog' AS $$ SELECT true $$;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.bloquear('caio', 'agenda_bia', 9) = 'ok0', 'contraprova: sem a conferência deveria bloquear a agenda da colega');
END $$;
RESET SESSION AUTHORIZATION;

ROLLBACK;
