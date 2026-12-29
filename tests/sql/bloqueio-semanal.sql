-- Bloqueio que repete toda semana e bloqueio pela gerência (migração
-- 20261124003180, R62), pela API de verdade: sessão authenticator com o papel e
-- o JWT de cada pessoa (por isso roda como supabase_admin; ver
-- scripts/test-db-local.mjs).
--   quem lança, encerra e remove: dona, administração e gerência; recepção,
--     profissional, outra loja e anônimo, nada;
--   as datas: dia certo no relógio da loja, dia inteiro e com hora, com e sem fim;
--   as ocorrências fecham a agenda de verdade (book_appointment_admin recusa);
--   a rotina diária só estica: data removida à mão não volta;
--   encerrar libera o que não começou e guarda o que passou;
--   o que a API não grava: marca do sistema, série e profissional de outra loja.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
-- a rotina diária confirma a cada repetição e não roda dentro de transação (bloqueio-semanal-concorrencia.sh a chama
-- de verdade); aqui, o mesmo passo, repetição por repetição
CREATE FUNCTION pg_temp.rotina() RETURNS bigint LANGUAGE sql AS $f$
  SELECT coalesce(sum(private.brizu_estender_bloqueio_semanal(b.id)), 0) FROM public.brizu_bloqueios_semanais AS b
$f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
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
CREATE FUNCTION pg_temp.hoje() RETURNS date LANGUAGE sql STABLE AS $f$
  SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date
$f$;
-- lança uma série; devolve o code da recusa ou 'ok'
CREATE FUNCTION pg_temp.lancar(_quem text, _args text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, 'SELECT coalesce(r ->> ''code'', ''ok'') FROM public.brizu_criar_bloqueio_semanal(' || _args || ') AS r')
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text), pg_temp.como(text, text),
  pg_temp.hoje(), pg_temp.lancar(text, text) TO PUBLIC;

DO $$
DECLARE
  v_loja uuid; v_loja_b uuid; v_ro uuid; v_x uuid; q text;
  v_pessoas text[] := ARRAY['dona', 'admin', 'gerente', 'recepcao', 'prof', 'dona_b'];
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY v_pessoas LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email) VALUES (pg_temp.id(q), 'prova-semanal-' || pg_temp.id(q) || '@teste.invalid');
  END LOOP;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Semanal A', 'prova-semanal-a-' || pg_temp.id('dona'), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Semanal B', 'prova-semanal-b-' || pg_temp.id('dona_b'), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Semanal RO', 'prova-semanal-ro-' || pg_temp.id('dona'), now() - interval '60 days', 'America/Sao_Paulo')
  RETURNING id INTO v_ro;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('prof'), 'professional'), (v_loja_b, pg_temp.id('dona_b'), 'owner'),
    (v_ro, pg_temp.id('dona'), 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO ids VALUES ('loja', v_loja), ('loja_b', v_loja_b), ('loja_ro', v_ro);
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Bia', pg_temp.id('prof')) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('bia', v_x);
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Caio') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('caio', v_x);
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja_b, 'De outra') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('de_outra', v_x);
  INSERT INTO public.services (shop_id, name) VALUES (v_loja, 'Atendimento') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('servico', v_x);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Ana', '11933330001') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('ana', v_x);
  SET LOCAL session_replication_role = origin;
END $$;

-- privilégios: ninguém grava a repetição por fora; as rotinas são do servidor
DO $$
DECLARE p text; f text;
BEGIN
  FOREACH p IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.confere(
      NOT has_any_column_privilege(p, 'public.brizu_bloqueios_semanais', 'INSERT, UPDATE')
      AND NOT has_table_privilege(p, 'public.brizu_bloqueios_semanais', 'DELETE, TRUNCATE'),
      p || ' grava brizu_bloqueios_semanais direto');
  END LOOP;
  PERFORM pg_temp.confere(NOT has_any_column_privilege('anon', 'public.brizu_bloqueios_semanais', 'SELECT'), 'anon lê as séries');
  FOREACH f IN ARRAY ARRAY['public.brizu_estender_bloqueios_semanais()', 'public.brizu_agendar_bloqueios_semanais()',
                           'private.brizu_estender_bloqueio_semanal(uuid)'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('authenticated', f, 'EXECUTE')
                        AND NOT has_function_privilege('anon', f, 'EXECUTE'), f || ' executável fora do servidor');
  END LOOP;
END $$;

-- as datas, com valores conhecidos: 05/01/2027 é terça
DO $$
DECLARE v text;
BEGIN
  SELECT string_agg((comeca AT TIME ZONE 'America/Sao_Paulo') || '>' || (termina AT TIME ZONE 'America/Sao_Paulo'), ' ' ORDER BY comeca)
    INTO v FROM private.brizu_datas_do_bloqueio_semanal('America/Sao_Paulo', 1::smallint, NULL, NULL, '2027-01-05', '2027-01-25');
  PERFORM pg_temp.confere(v = '2027-01-11 00:00:00>2027-01-12 00:00:00 2027-01-18 00:00:00>2027-01-19 00:00:00 2027-01-25 00:00:00>2027-01-26 00:00:00',
    'segundas de dia inteiro: ' || coalesce(v, 'nada'));
  SELECT string_agg((comeca AT TIME ZONE 'America/Sao_Paulo') || '>' || (termina AT TIME ZONE 'America/Sao_Paulo'), ' ' ORDER BY comeca)
    INTO v FROM private.brizu_datas_do_bloqueio_semanal('America/Sao_Paulo', 2::smallint, '12:00', '13:30', '2027-01-05', '2027-01-12');
  PERFORM pg_temp.confere(v = '2027-01-05 12:00:00>2027-01-05 13:30:00 2027-01-12 12:00:00>2027-01-12 13:30:00',
    'terças com hora, com as pontas: ' || coalesce(v, 'nada'));
  PERFORM pg_temp.confere(NOT EXISTS (
    SELECT 1 FROM private.brizu_datas_do_bloqueio_semanal('America/Sao_Paulo', 1::smallint, NULL, NULL, '2027-01-05', '2027-01-10')),
    'período sem segunda-feira devolveu data');
  -- mudança de horário: o dia inteiro continua de meia-noite a meia-noite, e a
  -- hora que o relógio pulou não vira bloqueio
  SELECT string_agg(extract(epoch FROM termina - comeca)::integer::text, ',' ORDER BY comeca)
    INTO v FROM private.brizu_datas_do_bloqueio_semanal('America/New_York', 0::smallint, NULL, NULL, '2027-03-07', '2027-03-21');
  PERFORM pg_temp.confere(v = '86400,82800,86400', 'dia inteiro na mudança de horário: ' || coalesce(v, 'nada'));
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- quem lança
DO $$
DECLARE q text; r text; args text;
BEGIN
  args := format('%L, 1, ''Folga'', %L, %L', pg_temp.id('loja'), pg_temp.hoje(), pg_temp.id('bia'));
  FOREACH q IN ARRAY ARRAY['recepcao', 'prof', 'dona_b'] LOOP
    r := pg_temp.lancar(q, args);
    PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', q || ' lançou a folga: ' || r);
    r := pg_temp.como(q, format('SELECT public.brizu_atendimentos_no_bloqueio_semanal(%L, 1, %L)', pg_temp.id('loja'), pg_temp.hoje()));
    PERFORM pg_temp.confere(r LIKE '42501:%', q || ' leu os atendimentos: ' || r);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.lancar('anonimo', args) LIKE '42501:%', 'anônimo lançou a folga');
  -- a segunda igual é recusada; outro dia ou outra pessoa, não
  PERFORM pg_temp.confere(pg_temp.lancar('gerente', args) = 'ok', 'a gerência não lançou a folga');
  PERFORM pg_temp.confere(pg_temp.lancar('dona', args) = 'JA_EXISTE', 'lançou a mesma folga duas vezes');
  PERFORM pg_temp.confere(pg_temp.lancar('admin', format('%L, 2, ''Folga'', %L, %L', pg_temp.id('loja'), pg_temp.hoje(), pg_temp.id('bia'))) = 'ok', 'a administração não lançou');
  PERFORM pg_temp.confere(pg_temp.lancar('dona', format('%L, 1, ''Reunião'', %L, NULL, ''08:00'', ''09:00'', ''Equipe toda'', %L',
    pg_temp.id('loja'), pg_temp.hoje(), pg_temp.hoje() + 30)) = 'ok', 'a dona não lançou a da loja toda');
  -- entradas ruins
  PERFORM pg_temp.confere(pg_temp.lancar('dona', format('%L, 1, ''Folga'', %L, %L', pg_temp.id('loja'), pg_temp.hoje(), pg_temp.id('de_outra'))) = 'PROFISSIONAL', 'profissional de outra loja entrou');
  PERFORM pg_temp.confere(pg_temp.lancar('dona', format('%L, 1, ''Folga'', %L', pg_temp.id('loja_ro'), pg_temp.hoje())) = 'SOMENTE_LEITURA', 'loja somente leitura lançou');
  PERFORM pg_temp.confere(pg_temp.lancar('dona', format('%L, 1, ''  '', %L', pg_temp.id('loja'), pg_temp.hoje())) = 'TEXTO', 'motivo vazio entrou');
  PERFORM pg_temp.confere(pg_temp.lancar('dona', format('%L, 1, ''X'', %L, NULL, NULL, NULL, '' GCAL: abc''', pg_temp.id('loja'), pg_temp.hoje())) = 'TEXTO', 'marca do Google entrou');
  FOREACH args IN ARRAY ARRAY[
    format('%L, 7, ''X'', %L', pg_temp.id('loja'), pg_temp.hoje()),
    format('%L, NULL, ''X'', %L', pg_temp.id('loja'), pg_temp.hoje()),
    format('%L, 1, ''X'', NULL', pg_temp.id('loja')),
    format('%L, 1, ''X'', %L', pg_temp.id('loja'), pg_temp.hoje() - 1),
    format('%L, 1, ''X'', %L', pg_temp.id('loja'), pg_temp.hoje() + 500),
    format('%L, 1, ''X'', %L, NULL, NULL, NULL, NULL, %L', pg_temp.id('loja'), pg_temp.hoje() + 5, pg_temp.hoje()),
    format('%L, 1, ''X'', %L, NULL, ''10:00''', pg_temp.id('loja'), pg_temp.hoje()),
    format('%L, 1, ''X'', %L, NULL, ''10:00'', ''10:00''', pg_temp.id('loja'), pg_temp.hoje()),
    -- período de um dia que não é o dia da semana pedido
    format('%L, %s, ''X'', %L, NULL, NULL, NULL, NULL, %L', pg_temp.id('loja'),
      (extract(dow FROM pg_temp.hoje())::integer + 2) % 7, pg_temp.hoje() + 1, pg_temp.hoje() + 1)
  ] LOOP
    r := pg_temp.lancar('dona', args);
    PERFORM pg_temp.confere(r = 'PERIODO', 'período ruim entrou: ' || args || ' = ' || r);
  END LOOP;
  -- a loja lê; outra loja e anônimo, não
  args := format('SELECT count(*)::text FROM public.brizu_bloqueios_semanais WHERE shop_id = %L', pg_temp.id('loja'));
  PERFORM pg_temp.confere(pg_temp.como('prof', args) = '3', 'o profissional não lê a folga da loja (ou recusa deixou série gravada)');
  PERFORM pg_temp.confere(pg_temp.como('dona_b', args) = '0', 'outra loja lê as séries');
  PERFORM pg_temp.confere(pg_temp.como('anonimo', args) LIKE '42501:%', 'anônimo lê as séries');
END $$;

-- o bloqueio avulso pela tabela: a gerência passa a gravar; o resto não
DO $$
DECLARE q text; r text; base text := 'INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, reason, serie_id) VALUES (%L, %L, now() + interval ''400 days'', now() + interval ''401 days'', ''Avulso'', %L, %L) RETURNING ''gravou''';
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'admin', 'gerente'] LOOP
    r := pg_temp.como(q, format(base, pg_temp.id('loja'), pg_temp.id('bia'), 'volta na segunda', NULL));
    PERFORM pg_temp.confere(r = 'gravou', q || ' não gravou o bloqueio: ' || r);
  END LOOP;
  FOREACH q IN ARRAY ARRAY['recepcao', 'prof', 'dona_b', 'anonimo'] LOOP
    r := pg_temp.como(q, format(base, pg_temp.id('loja'), NULL, NULL, NULL));
    PERFORM pg_temp.confere(r LIKE '42501:%', q || ' gravou bloqueio: ' || r);
    r := pg_temp.como(q, format('WITH d AS (DELETE FROM public.barber_schedule_blocks WHERE shop_id = %L RETURNING 1) SELECT count(*)::text FROM d', pg_temp.id('loja')));
    PERFORM pg_temp.confere(r = '0' OR r LIKE '42501:%', q || ' apagou bloqueio: ' || r);
  END LOOP;
  FOREACH q IN ARRAY ARRAY['gcal:evt', ' GCal : evt', 'feriado_nacional:2027-01-01', 'feriado_regional:x', 'feriado:x', 'dia_fechado:2027-01-02'] LOOP
    r := pg_temp.como('dona', format(base, pg_temp.id('loja'), NULL, q, NULL));
    PERFORM pg_temp.confere(r = '42501:motivo_reservado', 'a API gravou a marca ' || q || ': ' || r);
    r := pg_temp.como('dona', format('UPDATE public.barber_schedule_blocks SET reason = %L WHERE shop_id = %L AND title = ''Avulso'' RETURNING ''mudou''', q, pg_temp.id('loja')));
    PERFORM pg_temp.confere(r = '42501:motivo_reservado', 'a API trocou o motivo pela marca ' || q || ': ' || coalesce(r, 'nada'));
  END LOOP;
  r := pg_temp.como('dona', format(base, pg_temp.id('loja'), pg_temp.id('de_outra'), NULL, NULL));
  PERFORM pg_temp.confere(r = '42501:profissional_de_outra_loja', 'bloqueio para profissional de outra loja: ' || r);
  r := pg_temp.como('dona', format('INSERT INTO public.barber_schedule_blocks (shop_id, starts_at, ends_at, serie_id) SELECT %L, now() + interval ''1 day'', now() + interval ''2 days'', id FROM public.brizu_bloqueios_semanais LIMIT 1 RETURNING ''gravou''', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = '42501:ocorrencia_de_serie', 'a API gravou ocorrência de série: ' || r);
END $$;

RESET SESSION AUTHORIZATION;

-- as ocorrências fecham a agenda, a rotina só estica e encerrar libera
DO $$
DECLARE
  v_serie uuid; v_ate date; v_n integer; v_r jsonb; v_removida timestamptz; v_dia timestamptz; v_err text; v_ok boolean;
  v_total integer; v_apt uuid;
BEGIN
  SELECT id, materializado_ate INTO STRICT v_serie, v_ate FROM public.brizu_bloqueios_semanais
   WHERE shop_id = pg_temp.id('loja') AND professional_id = pg_temp.id('bia') AND dia_da_semana = 1;
  PERFORM pg_temp.confere(v_ate = (pg_temp.hoje() + interval '12 months')::date, 'horizonte de 12 meses: ' || v_ate);
  SELECT count(*) INTO v_total FROM public.barber_schedule_blocks WHERE serie_id = v_serie;
  PERFORM pg_temp.confere(v_total BETWEEN 52 AND 53, 'ocorrências em 12 meses: ' || v_total);
  PERFORM pg_temp.confere(NOT EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks AS b
     WHERE b.serie_id = v_serie
       AND (extract(dow FROM b.starts_at AT TIME ZONE 'America/Sao_Paulo') <> 1
            OR (b.starts_at AT TIME ZONE 'America/Sao_Paulo')::time <> '00:00'
            OR b.professional_id IS DISTINCT FROM pg_temp.id('bia') OR b.title <> 'Folga')), 'ocorrência fora da segunda-feira inteira da Bia');
  -- a série com fim não passa dele
  PERFORM pg_temp.confere(NOT EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks AS b JOIN public.brizu_bloqueios_semanais AS s ON s.id = b.serie_id
     WHERE s.vale_ate IS NOT NULL AND (b.starts_at AT TIME ZONE 'America/Sao_Paulo')::date > s.vale_ate), 'ocorrência depois do fim');

  -- a agenda recusa a Bia na segunda (de noite, longe da reunião) e aceita o Caio
  SELECT min(starts_at) + interval '20 hours' INTO v_dia FROM public.barber_schedule_blocks
   WHERE serie_id = v_serie AND starts_at > now() + interval '7 days';
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT ok, error INTO v_ok, v_err FROM public.book_appointment_admin(pg_temp.id('loja'), pg_temp.id('bia'),
    pg_temp.id('servico'), pg_temp.id('ana'), v_dia, v_dia + interval '30 minutes', 50, NULL, false, true);
  PERFORM pg_temp.confere(v_ok IS FALSE AND v_err = 'blocked', 'marcou na folga: ' || coalesce(v_err, 'sem erro'));
  SELECT ok, error INTO v_ok, v_err FROM public.book_appointment_admin(pg_temp.id('loja'), pg_temp.id('caio'),
    pg_temp.id('servico'), pg_temp.id('ana'), v_dia, v_dia + interval '30 minutes', 50, NULL, false, true);
  PERFORM pg_temp.confere(v_ok, 'a folga da Bia fechou a agenda do Caio: ' || coalesce(v_err, ''));

  -- a prévia acha o atendimento do Caio na segunda e não o conta na terça
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('gerente'), 'role', 'authenticated')::text, true);
  v_r := public.brizu_atendimentos_no_bloqueio_semanal(pg_temp.id('loja'), 1, pg_temp.hoje(), pg_temp.id('caio'));
  PERFORM pg_temp.confere((v_r ->> 'total')::integer = 1 AND v_r #>> '{atendimentos,0,cliente}' = 'Ana'
    AND v_r #>> '{atendimentos,0,profissional}' = 'Caio', 'prévia da segunda: ' || v_r::text);
  PERFORM pg_temp.confere((public.brizu_atendimentos_no_bloqueio_semanal(pg_temp.id('loja'), 1, pg_temp.hoje()) ->> 'total')::integer = 1, 'prévia da loja toda');
  PERFORM pg_temp.confere((public.brizu_atendimentos_no_bloqueio_semanal(pg_temp.id('loja'), 2, pg_temp.hoje(), pg_temp.id('caio')) ->> 'total')::integer = 0, 'prévia da terça');
  PERFORM pg_temp.confere((public.brizu_atendimentos_no_bloqueio_semanal(pg_temp.id('loja'), 1, pg_temp.hoje(), pg_temp.id('caio'), '08:00', '19:59') ->> 'total')::integer = 0, 'prévia fora da hora');
  PERFORM set_config('request.jwt.claims', '', true);

  -- a rotina: uma data removida à mão fica removida; o fim do horizonte volta a ser criado
  SELECT starts_at INTO v_removida FROM public.barber_schedule_blocks WHERE serie_id = v_serie ORDER BY starts_at OFFSET 3 LIMIT 1;
  DELETE FROM public.barber_schedule_blocks WHERE serie_id = v_serie AND starts_at = v_removida;
  DELETE FROM public.barber_schedule_blocks WHERE serie_id = v_serie AND (starts_at AT TIME ZONE 'America/Sao_Paulo')::date > v_ate - 28;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM pg_temp.confere(v_n = 4, 'montagem: eram para ser 4 segundas em 28 dias, foram ' || v_n);
  UPDATE public.brizu_bloqueios_semanais SET materializado_ate = v_ate - 28 WHERE id = v_serie;
  PERFORM pg_temp.confere(pg_temp.rotina() = 4, 'a rotina não esticou as 4 semanas');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.barber_schedule_blocks WHERE serie_id = v_serie AND starts_at = v_removida), 'a data removida à mão voltou');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.barber_schedule_blocks WHERE serie_id = v_serie) = v_total - 1, 'a rotina mudou o total');
  PERFORM pg_temp.confere(pg_temp.rotina() = 0, 'rodar de novo criou ocorrência');

  -- encerrar: recepção e outra loja não; a gerência libera o futuro e guarda o passado
  UPDATE public.barber_schedule_blocks SET starts_at = now() - interval '8 days', ends_at = now() - interval '7 days'
   WHERE id = (SELECT id FROM public.barber_schedule_blocks WHERE serie_id = v_serie ORDER BY starts_at LIMIT 1);
  FOREACH v_err IN ARRAY ARRAY['recepcao', 'prof', 'dona_b'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(v_err), 'role', 'authenticated')::text, true);
    PERFORM pg_temp.confere(public.brizu_encerrar_bloqueio_semanal(v_serie) ->> 'code' = 'NAO_ENCONTRADO', v_err || ' encerrou a folga');
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('gerente'), 'role', 'authenticated')::text, true);
  v_r := public.brizu_encerrar_bloqueio_semanal(v_serie);
  PERFORM pg_temp.confere((v_r ->> 'ok')::boolean AND (v_r ->> 'removidas')::integer = v_total - 2, 'encerrar: ' || v_r::text);
  PERFORM pg_temp.confere((SELECT count(*) FROM public.barber_schedule_blocks WHERE serie_id = v_serie) = 1, 'o passado não ficou');
  PERFORM pg_temp.confere(public.brizu_encerrar_bloqueio_semanal(v_serie) = '{"ok": true, "removidas": 0}'::jsonb, 'encerrar de novo');
  UPDATE public.brizu_bloqueios_semanais SET materializado_ate = v_ate - 28 WHERE id = v_serie;
  PERFORM pg_temp.confere(pg_temp.rotina() = 0, 'a rotina reabriu a série encerrada');
  -- o horário voltou a ficar livre para a Bia, e a mesma folga pode ser lançada de novo
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT ok, error INTO v_ok, v_err FROM public.book_appointment_admin(pg_temp.id('loja'), pg_temp.id('bia'),
    pg_temp.id('servico'), pg_temp.id('ana'), v_dia, v_dia + interval '30 minutes', 50, NULL, false, true);
  PERFORM pg_temp.confere(v_ok, 'encerrada, a segunda continua fechada: ' || coalesce(v_err, ''));
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('dona'), 'role', 'authenticated')::text, true);
  v_r := public.brizu_criar_bloqueio_semanal(pg_temp.id('loja'), 1, 'Folga', pg_temp.hoje(), pg_temp.id('bia'));
  PERFORM pg_temp.confere((v_r ->> 'ok')::boolean, 'relançar depois de encerrar: ' || v_r::text);
  -- bloquear não mexe no atendimento já marcado
  PERFORM pg_temp.confere((SELECT count(*) FROM public.appointments WHERE professional_id = pg_temp.id('bia') AND status IN ('pending', 'confirmed')) = 1,
    'o bloqueio mexeu no atendimento marcado');
  PERFORM set_config('request.jwt.claims', '', true);
END $$;

-- encerrar no próprio dia (20261124003182): o que já começou hoje continua fechado, e o resto é liberado
DO $$
DECLARE v_r jsonb; v_serie uuid; v_prof uuid;
BEGIN
  INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('loja'), 'Hoje') RETURNING id INTO v_prof;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('dona'), 'role', 'authenticated')::text, true);
  v_r := public.brizu_criar_bloqueio_semanal(pg_temp.id('loja'), extract(dow FROM pg_temp.hoje())::integer, 'Folga de hoje', pg_temp.hoje(), v_prof);
  v_serie := (v_r ->> 'id')::uuid;
  PERFORM pg_temp.confere((public.brizu_encerrar_bloqueio_semanal(v_serie) ->> 'removidas')::integer = (v_r ->> 'criadas')::integer - 1,
    'encerrar no próprio dia não liberou as próximas datas');
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(starts_at <= now() AND ends_at > now()) FROM public.barber_schedule_blocks WHERE serie_id = v_serie),
    'encerrar no próprio dia mexeu no bloqueio de hoje');
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.confere(pg_temp.rotina() = 0, 'a rotina recriou data da repetição encerrada hoje');
END $$;

-- lançar devolve quem ficou embaixo, e o avulso pega a mesma trava (20261124003182)
DO $$
DECLARE v_r jsonb; v_prof uuid; v_dia timestamptz; v_ok boolean; v_err text; v_ag uuid; q text;
BEGIN
  INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('loja'), 'Embaixo') RETURNING id INTO v_prof;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (pg_temp.id('loja'), v_prof, pg_temp.id('servico')) ON CONFLICT DO NOTHING;
  v_dia := ((pg_temp.hoje() + 9) + time '14:00') AT TIME ZONE 'America/Sao_Paulo';
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT ok, error INTO v_ok, v_err FROM public.book_appointment_admin(pg_temp.id('loja'), v_prof,
    pg_temp.id('servico'), pg_temp.id('ana'), v_dia, v_dia + interval '30 minutes', 50, NULL, true, true);
  PERFORM pg_temp.confere(v_ok, 'montagem: não marcou: ' || coalesce(v_err, ''));
  SELECT id INTO v_ag FROM public.appointments WHERE professional_id = v_prof;
  -- recusas: quem não é da gestão, profissional de outra loja, período, texto e marca do sistema
  FOREACH q IN ARRAY ARRAY['recepcao', 'prof', 'dona_b'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(q), 'role', 'authenticated')::text, true);
    PERFORM pg_temp.confere(public.brizu_criar_bloqueio(pg_temp.id('loja'), v_dia, v_dia + interval '1 hour', 'X') ->> 'code' = 'SEM_PERMISSAO', q || ' lançou bloqueio');
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('gerente'), 'role', 'authenticated')::text, true);
  PERFORM pg_temp.confere(public.brizu_criar_bloqueio(pg_temp.id('loja'), v_dia, v_dia, 'X') ->> 'code' = 'PERIODO', 'fim igual ao começo');
  PERFORM pg_temp.confere(public.brizu_criar_bloqueio(pg_temp.id('loja'), now() - interval '2 days', now() - interval '1 day', 'X') ->> 'code' = 'PERIODO', 'período que já passou');
  PERFORM pg_temp.confere(public.brizu_criar_bloqueio(pg_temp.id('loja'), v_dia, v_dia + interval '400 days', 'X') ->> 'code' = 'PERIODO', 'mais de um ano');
  PERFORM pg_temp.confere(public.brizu_criar_bloqueio(pg_temp.id('loja'), v_dia, v_dia + interval '1 hour', ' ') ->> 'code' = 'TEXTO', 'sem título');
  PERFORM pg_temp.confere(public.brizu_criar_bloqueio(pg_temp.id('loja'), v_dia, v_dia + interval '1 hour', 'X', NULL, 'gcal:evt') ->> 'code' = 'TEXTO', 'marca do Google');
  PERFORM pg_temp.confere(public.brizu_criar_bloqueio(pg_temp.id('loja'), v_dia, v_dia + interval '1 hour', 'X', gen_random_uuid()) ->> 'code' = 'PROFISSIONAL', 'profissional de outra loja');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.barber_schedule_blocks WHERE title = 'X'), 'recusa gravou bloqueio');
  -- o avulso: trava, bloqueio gravado e o atendimento de volta, intacto
  v_r := public.brizu_criar_bloqueio(pg_temp.id('loja'), v_dia - interval '1 hour', v_dia + interval '1 hour', 'Consulta', v_prof, 'detalhe');
  PERFORM pg_temp.confere(v_r #>> '{marcados,total}' = '1' AND v_r #>> '{marcados,atendimentos,0,id}' = v_ag::text
    AND v_r #>> '{marcados,atendimentos,0,cliente}' = 'Ana', 'o avulso não devolveu quem ficou embaixo: ' || v_r::text);
  PERFORM pg_temp.confere((SELECT (title, reason, professional_id, serie_id IS NULL) = ('Consulta', 'detalhe', v_prof, true)
    FROM public.barber_schedule_blocks WHERE id = (v_r ->> 'id')::uuid), 'o avulso gravou outra coisa');
  -- o segundo toque: nada a mais; com outro detalhe, ou para outra pessoa, é outro bloqueio
  PERFORM pg_temp.confere(public.brizu_criar_bloqueio(pg_temp.id('loja'), v_dia - interval '1 hour', v_dia + interval '1 hour', ' Consulta', v_prof, 'detalhe ') ->> 'code' = 'JA_EXISTE', 'dois bloqueios iguais');
  PERFORM pg_temp.confere(public.brizu_criar_bloqueio(pg_temp.id('loja'), v_dia - interval '1 hour', v_dia + interval '1 hour', 'Consulta', v_prof, 'outro') ->> 'ok' = 'true', 'outro detalhe foi recusado');
  PERFORM pg_temp.confere(public.brizu_criar_bloqueio(pg_temp.id('loja'), v_dia - interval '1 hour', v_dia + interval '1 hour', 'Consulta', pg_temp.id('bia')) ->> 'ok' = 'true', 'o mesmo período para outra pessoa foi recusado');
  -- a repetição, no mesmo dia da semana
  v_r := public.brizu_criar_bloqueio_semanal(pg_temp.id('loja'), extract(dow FROM pg_temp.hoje() + 9)::integer, 'Curso', pg_temp.hoje(), v_prof);
  PERFORM pg_temp.confere(v_r #>> '{marcados,total}' = '1' AND v_r #>> '{marcados,atendimentos,0,id}' = v_ag::text,
    'a repetição não devolveu quem ficou embaixo: ' || v_r::text);
  PERFORM pg_temp.confere((SELECT status::text FROM public.appointments WHERE id = v_ag) IN ('pending', 'confirmed'), 'bloquear mexeu no atendimento');
  PERFORM set_config('request.jwt.claims', '', true);
END $$;

-- a rotina não pede trava nem grava quando não há data nova
DO $$
DECLARE v_prof uuid; v_serie uuid; v_antes date;
BEGIN
  INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('loja'), 'Sem data nova') RETURNING id INTO v_prof;
  -- conferida até ontem do horizonte, e o dia que falta não é o da folga
  INSERT INTO public.brizu_bloqueios_semanais (shop_id, professional_id, dia_da_semana, titulo, vale_de, materializado_ate)
  VALUES (pg_temp.id('loja'), v_prof, (extract(dow FROM (pg_temp.hoje() + interval '12 months')::date)::integer + 3) % 7, 'Sem data', pg_temp.hoje(),
          (pg_temp.hoje() + interval '12 months')::date - 1)
  RETURNING id, materializado_ate INTO v_serie, v_antes;
  PERFORM pg_temp.confere(private.brizu_estender_bloqueio_semanal(v_serie) = 0, 'criou data onde não havia');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
    AND ((classid::bigint << 32) | objid::bigint) = hashtextextended('booking-professional:' || v_prof::text, 0)), 'pegou a trava sem data a criar');
  -- com a semana inteira por conferir, a folga entra: nenhuma data se perde por não ter gravado o avanço
  UPDATE public.brizu_bloqueios_semanais SET materializado_ate = v_antes - 7 WHERE id = v_serie;
  PERFORM pg_temp.confere(private.brizu_estender_bloqueio_semanal(v_serie) = 1, 'a data da semana não foi criada');
END $$;

-- lançar pega a trava das reservas de cada profissional da loja: a repetição e, com outra profissional, o avulso
DO $$
DECLARE v_prof uuid; v_r jsonb; v_chave bigint;
BEGIN
  INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('loja'), 'Trava do avulso') RETURNING id INTO v_prof;
  v_chave := hashtextextended('booking-professional:' || v_prof::text, 0);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('dona'), 'role', 'authenticated')::text, true);
  v_r := public.brizu_criar_bloqueio(pg_temp.id('loja'), now() + interval '20 days', now() + interval '21 days', 'Reforma', v_prof);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
    AND ((classid::bigint << 32) | objid::bigint) = v_chave), 'o avulso foi lançado sem a trava das reservas');

  INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('loja'), 'Trava') RETURNING id INTO v_prof;
  v_chave := hashtextextended('booking-professional:' || v_prof::text, 0);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
    AND ((classid::bigint << 32) | objid::bigint) = v_chave), 'a trava já estava tomada: a prova não prova nada');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('dona'), 'role', 'authenticated')::text, true);
  v_r := public.brizu_criar_bloqueio_semanal(pg_temp.id('loja'), 3, 'Reunião', pg_temp.hoje(), NULL, '07:00', '07:30');
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.confere((v_r ->> 'ok')::boolean, 'bloqueio semanal da loja: ' || v_r::text);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
    AND ((classid::bigint << 32) | objid::bigint) = v_chave), 'lançou sem a trava das reservas');
END $$;

-- bloqueio que veio do Google não sai pela API; feriado reaberto e avulso saem
INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, reason)
SELECT pg_temp.id('loja'), CASE WHEN m LIKE 'gcal%' THEN pg_temp.id('bia') END, now() + interval '400 days', now() + interval '401 days', 'Origem', m
  FROM unnest(ARRAY['gcal:evt-1', 'feriado_nacional:2028-01-01', NULL]) AS m;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r text; q text;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'gerente'] LOOP
    r := pg_temp.como(q, format('WITH d AS (DELETE FROM public.barber_schedule_blocks WHERE shop_id = %L AND reason = ''gcal:evt-1'' RETURNING 1) SELECT count(*)::text FROM d', pg_temp.id('loja')));
    PERFORM pg_temp.confere(r = '42501:bloqueio_do_google', q || ' apagou bloqueio do Google: ' || coalesce(r, 'nada'));
  END LOOP;
  r := pg_temp.como('gerente', format('WITH d AS (DELETE FROM public.barber_schedule_blocks WHERE shop_id = %L AND title = ''Origem'' AND reason IS DISTINCT FROM ''gcal:evt-1'' RETURNING 1) SELECT count(*)::text FROM d', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = '2', 'gerente não removeu feriado e avulso: ' || coalesce(r, 'nada'));
END $$;
RESET SESSION AUTHORIZATION;

-- CONTRAPROVA: sem o gatilho, a API gravaria e apagaria a marca do Google
ALTER TABLE public.barber_schedule_blocks DISABLE TRIGGER brizu_bloqueio_pela_api;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r text;
BEGIN
  r := pg_temp.como('dona', format('INSERT INTO public.barber_schedule_blocks (shop_id, starts_at, ends_at, reason) VALUES (%L, now() + interval ''1 day'', now() + interval ''2 days'', ''gcal:evt'') RETURNING ''gravou''', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = 'gravou', 'contraprova: sem o gatilho deveria gravar: ' || r);
  r := pg_temp.como('dona', format('WITH d AS (DELETE FROM public.barber_schedule_blocks WHERE shop_id = %L AND reason = ''gcal:evt-1'' RETURNING 1) SELECT count(*)::text FROM d', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = '1', 'contraprova: sem o gatilho deveria apagar: ' || coalesce(r, 'nada'));
END $$;
RESET SESSION AUTHORIZATION;

ROLLBACK;
