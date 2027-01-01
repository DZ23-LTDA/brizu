-- 3529 (item 1.268): a equipe muda a hora, e o cliente recebe um aviso com a hora certa.
-- Pela API de verdade (sessão authenticator com o JWT de cada pessoa). Roda numa transação e DESFAZ tudo (ROLLBACK).
--   o ATAQUE falha: ninguém da API lê o aviso, que traz o telefone; quem não opera a agenda não move nem enfileira;
--   mudanças seguidas viram UM aviso, partindo da hora que o cliente conhecia; cancelado ou mudado de novo, o aviso se cala.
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
CREATE TEMP TABLE relogio (base timestamptz) ON COMMIT DROP;
GRANT SELECT ON ids, relogio TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- a hora de cada atendimento, em minutos desde a base
CREATE FUNCTION pg_temp.t(_min integer) RETURNS timestamptz LANGUAGE sql STABLE AS $f$ SELECT base + make_interval(mins => _min) FROM relogio $f$;
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  IF _quem = 'anonimo' THEN
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    SET LOCAL ROLE anon;
  ELSIF _quem = 'servidor' THEN
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    SET LOCAL ROLE service_role;
  ELSE
    IF pg_temp.id(_quem) IS NULL THEN RAISE EXCEPTION 'FALHOU: pessoa % sem id', _quem; END IF;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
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
-- a equipe move pelo caminho da tela: 'ok' ou o código. _agenda vazia mantém o profissional
CREATE FUNCTION pg_temp.mover(_quem text, _apt text, _min integer, _agenda text DEFAULT 'agenda_bia') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r text := pg_temp.como(_quem, format('SELECT public.brizu_mover_atendimento(_appointment_id => %L, _professional_id => %L, _starts_at => %L, _confirmar_expediente => true)',
                                             pg_temp.id(_apt), pg_temp.id(_agenda), pg_temp.t(_min)));
BEGIN
  IF r LIKE '42501:%' THEN RETURN '42501'; END IF;
  RETURN coalesce(r::jsonb ->> 'code', 'ok');
END $f$;
-- a fila do canal: "de>para", em minutos desde a base
CREATE FUNCTION pg_temp.fila() RETURNS text LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT coalesce(string_agg(coalesce(round(extract(epoch FROM (o.payload ->> 'de')::timestamptz - pg_temp.t(0)) / 60)::text, '?') || '>'
                             || round(extract(epoch FROM (o.payload ->> 'para')::timestamptz - pg_temp.t(0)) / 60)
                             || CASE WHEN o.next_attempt_at > now() THEN '' ELSE '!já' END, ' ' ORDER BY o.created_at), 'vazia')
    FROM public.outbox_events AS o WHERE o.tenant_id = pg_temp.id('loja') AND o.channel = 'hora_nova' AND o.status = 'PENDING'
$f$;
-- os avisos do aparelho: quantos trazem a marca, de quantos
CREATE FUNCTION pg_temp.aparelho() RETURNS text LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT count(*) FILTER (WHERE o.payload @> '{"cliente_a_parte": true}') || '/' || count(*)
    FROM public.outbox_events AS o WHERE o.tenant_id = pg_temp.id('loja') AND o.channel = 'push'
$f$;
CREATE FUNCTION pg_temp.recomecar() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $f$
BEGIN
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja');
  DELETE FROM private.brizu_atrasos_do_horario WHERE appointment_id IN (SELECT id FROM ids);
  DELETE FROM public.barber_schedule_blocks WHERE shop_id = pg_temp.id('loja');
  UPDATE public.appointments SET starts_at = pg_temp.t(0), ends_at = pg_temp.t(30), status = 'confirmed', professional_id = pg_temp.id('agenda_bia')
   WHERE id = pg_temp.id('da_ana');
  UPDATE public.appointments SET starts_at = pg_temp.t(60), ends_at = pg_temp.t(90), status = 'confirmed' WHERE id = pg_temp.id('sem_canal');
  SET LOCAL session_replication_role = origin;
END $f$;
CREATE FUNCTION pg_temp.dono(_sql text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $f$ BEGIN EXECUTE _sql; END $f$;

DO $$
DECLARE
  -- um fuso em que agora são 10 h: o expediente não depende da hora em que a prova roda
  v_d integer := mod(extract(hour FROM now() AT TIME ZONE 'UTC')::integer - 10 + 36, 24) - 12;
  v_fuso text := CASE WHEN v_d >= 0 THEN 'Etc/GMT+' || v_d ELSE 'Etc/GMT-' || -v_d END;
  v_loja uuid; v_x uuid; q text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO relogio VALUES (date_trunc('hour', now()) + interval '2 hours');
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'bia', 'caio', 'cliente', 'estranho', 'ex'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(q), 'prova-hora-nova-' || pg_temp.id(q) || '@teste.invalid', now());
  END LOOP;
  INSERT INTO public.shops (owner_id, ramos, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
  VALUES (pg_temp.id('dona'), ARRAY['barbearia'], 'Prova Hora Nova', 'prova-hora-nova-' || pg_temp.id('dona'), 'pro', 'active',
          now() + interval '10 days', now() + interval '10 days', v_fuso) RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  -- 'ex' já saiu da equipe
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('bia'), 'professional'), (v_loja, pg_temp.id('caio'), 'professional') ON CONFLICT DO NOTHING;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '08:00', '20:00', false FROM generate_series(0, 6) AS d;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active) VALUES (v_loja, 'Corte', 80, 30, true) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('corte', v_x);
  FOREACH q IN ARRAY ARRAY['bia', 'caio'] LOOP
    INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, q, pg_temp.id(q), true) RETURNING id INTO v_x;
    INSERT INTO ids VALUES ('agenda_' || q, v_x);
    INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, v_x, pg_temp.id('corte'));
  END LOOP;
  -- Ana só tem telefone: é quem hoje não fica sabendo. A outra ficha não tem por onde avisar
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Ana', '11955553529') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('ana', v_x);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Sem contato', '000') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('ficha_sem_canal', v_x);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('corte'), pg_temp.id('ana'), pg_temp.t(0), pg_temp.t(30), 'confirmed', 80) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('da_ana', v_x);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('corte'), pg_temp.id('ficha_sem_canal'), pg_temp.t(60), pg_temp.t(90), 'confirmed', 80) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('sem_canal', v_x);
  SET LOCAL session_replication_role = origin;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text), pg_temp.t(integer), pg_temp.como(text, text),
  pg_temp.mover(text, text, integer, text), pg_temp.fila(), pg_temp.aparelho(), pg_temp.recomecar(), pg_temp.dono(text) TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- ---------------------------------------------------------------- quem opera a agenda move, e o cliente é avisado; os outros, não
DO $$
DECLARE q text; r text;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao'] LOOP
    PERFORM pg_temp.recomecar();
    r := pg_temp.mover(q, 'da_ana', 120) || ' ' || pg_temp.fila();
    PERFORM pg_temp.confere(r = 'ok 0>120', q || ': esperava um aviso de 0 para 120, veio ' || coalesce(r, 'nulo'));
    PERFORM pg_temp.confere(pg_temp.aparelho() = '1/1', q || ': o aviso do aparelho devia ir só para a equipe: ' || pg_temp.aparelho());
  END LOOP;
  FOREACH q IN ARRAY ARRAY['bia', 'caio', 'cliente', 'estranho', 'ex', 'anonimo'] LOOP
    PERFORM pg_temp.recomecar();
    r := pg_temp.mover(q, 'da_ana', 120) || ' ' || pg_temp.fila();
    PERFORM pg_temp.confere(r IN ('NAO_ENCONTRADO vazia', '42501 vazia'), q || ' moveu ou enfileirou: ' || coalesce(r, 'nulo'));
  END LOOP;
END $$;

-- ---------------------------------------------------------------- um aviso por mudança
DO $$
DECLARE r text;
BEGIN
  PERFORM pg_temp.recomecar();
  -- duas mudanças antes de o primeiro sair: um aviso, da hora que a Ana conhecia para a última
  r := pg_temp.mover('recepcao', 'da_ana', 120) || pg_temp.mover('recepcao', 'da_ana', 180) || ' ' || pg_temp.fila();
  PERFORM pg_temp.confere(r = 'okok 0>180', 'duas mudanças seguidas: ' || coalesce(r, 'nulo'));
  -- voltou à hora de sempre: não há o que dizer
  r := pg_temp.mover('recepcao', 'da_ana', 0) || ' ' || pg_temp.fila();
  PERFORM pg_temp.confere(r = 'ok vazia', 'voltou à hora de antes e ainda avisaria: ' || coalesce(r, 'nulo'));
  -- o primeiro já saiu: a próxima mudança parte da hora que ele levou, e não apaga o que foi entregue
  PERFORM pg_temp.mover('recepcao', 'da_ana', 120);
  PERFORM pg_temp.dono(format('UPDATE public.outbox_events SET status = ''DELIVERED'' WHERE tenant_id = %L AND channel = ''hora_nova''', pg_temp.id('loja')));
  r := pg_temp.mover('recepcao', 'da_ana', 180) || ' ' || pg_temp.fila();
  PERFORM pg_temp.confere(r = 'ok 120>180', 'depois de entregue: ' || coalesce(r, 'nulo'));
  -- o primeiro está saindo agora: pode chegar ou se calar, e a hora que ela conhece fica sem dizer, também na mudança seguinte
  PERFORM pg_temp.recomecar();
  PERFORM pg_temp.mover('recepcao', 'da_ana', 120);
  PERFORM pg_temp.dono(format('UPDATE public.outbox_events SET status = ''PROCESSING'' WHERE tenant_id = %L AND channel = ''hora_nova''', pg_temp.id('loja')));
  r := pg_temp.mover('recepcao', 'da_ana', 180) || ' ' || pg_temp.fila();
  PERFORM pg_temp.confere(r = 'ok ?>180', 'com um aviso a caminho: ' || coalesce(r, 'nulo'));
  r := pg_temp.mover('recepcao', 'da_ana', 240) || ' ' || pg_temp.fila();
  PERFORM pg_temp.confere(r = 'ok ?>240', 'a hora incerta virou certa: ' || coalesce(r, 'nulo'));
  -- mesma hora, nada muda
  PERFORM pg_temp.recomecar();
  r := pg_temp.mover('recepcao', 'da_ana', 0) || ' ' || pg_temp.fila() || ' ' || pg_temp.aparelho();
  PERFORM pg_temp.confere(r = 'ok vazia 0/0', 'a mesma hora avisou: ' || coalesce(r, 'nulo'));
  -- só o profissional mudou: continua como era, sem hora nova
  r := pg_temp.mover('recepcao', 'da_ana', 0, 'agenda_caio') || ' ' || pg_temp.fila() || ' ' || pg_temp.aparelho();
  PERFORM pg_temp.confere(r = 'ok vazia 0/1', 'trocar só o profissional: ' || coalesce(r, 'nulo'));
  -- sem telefone, conta nem e-mail: nada na fila, e a mudança vale
  PERFORM pg_temp.recomecar();
  r := pg_temp.mover('recepcao', 'sem_canal', 240) || ' ' || pg_temp.fila();
  PERFORM pg_temp.confere(r = 'ok vazia', 'quem não tem por onde ser avisado: ' || coalesce(r, 'nulo'));
END $$;

-- ---------------------------------------------------------------- o atraso do profissional tem o aviso dele
DO $$
DECLARE v jsonb; r text;
BEGIN
  PERFORM pg_temp.recomecar();
  v := pg_temp.como('bia', format('SELECT public.brizu_previa_do_atraso(%L, 15) -> ''lista''', pg_temp.id('agenda_bia')))::jsonb;
  r := pg_temp.como('bia', format('SELECT public.brizu_avisar_atraso(%L, 15, %L) ->> ''ok''', pg_temp.id('agenda_bia'), v)) || ' ' || pg_temp.fila();
  PERFORM pg_temp.confere(r = 'true vazia', 'o atraso avisaria duas vezes: ' || coalesce(r, 'nulo'));
  -- a recepção muda a hora antes de o aviso do atraso sair: a Ana ainda não sabe do atraso
  r := pg_temp.mover('recepcao', 'da_ana', 120) || ' ' || pg_temp.fila();
  PERFORM pg_temp.confere(r = 'ok ?>120', 'citaria a hora do atraso, que ela não recebeu: ' || coalesce(r, 'nulo'));
END $$;

-- ---------------------------------------------------------------- o que o envio lê
DO $$
DECLARE
  q text; r text;
  v_ler text := 'SELECT (x ->> ''telefone'') || ''/'' || (x ->> ''cliente'') || ''/'' || (x ->> ''profissional'') FROM public.brizu_aviso_da_hora_nova(%L, %L) AS x';
BEGIN
  PERFORM pg_temp.recomecar();
  PERFORM pg_temp.mover('recepcao', 'da_ana', 120, 'agenda_caio');
  r := pg_temp.como('servidor', format(v_ler, pg_temp.id('da_ana'), pg_temp.t(120)));
  PERFORM pg_temp.confere(r = '11955553529/Ana/caio', 'o aviso devia trazer o telefone e quem atende agora: ' || coalesce(r, 'nulo'));
  PERFORM pg_temp.confere(pg_temp.como('servidor', format(v_ler, pg_temp.id('da_ana'), pg_temp.t(0))) IS NULL, 'avisaria uma hora que já não vale');
  FOREACH q IN ARRAY ARRAY['dona', 'recepcao', 'bia', 'cliente', 'estranho', 'ex', 'anonimo'] LOOP
    r := pg_temp.como(q, format(v_ler, pg_temp.id('da_ana'), pg_temp.t(120)));
    PERFORM pg_temp.confere(r LIKE '42501:%', q || ' leu o telefone pela API: ' || coalesce(r, 'nulo'));
  END LOOP;
  PERFORM pg_temp.dono(format('UPDATE public.appointments SET status = ''canceled'' WHERE id = %L', pg_temp.id('da_ana')));
  PERFORM pg_temp.confere(pg_temp.como('servidor', format(v_ler, pg_temp.id('da_ana'), pg_temp.t(120))) IS NULL, 'avisaria um horário cancelado');
END $$;

RESET SESSION AUTHORIZATION;

ROLLBACK;
