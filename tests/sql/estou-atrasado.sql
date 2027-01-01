-- 3527 e 3528 (itens 1.266 e 1.267): "Estou atrasado", e o cliente que não perde nada por isso.
-- Pela API de verdade (sessão authenticator com o JWT de cada pessoa). Roda numa transação e DESFAZ tudo (ROLLBACK).
--   o ATAQUE falha: ninguém empurra a agenda de outro, nem quem saiu; ninguém passa por cima de reserva sendo paga, bloqueio,
--     intervalo, fechamento ou Google; lista inventada não grava; ajustes seguidos não passam de 30 min; a isenção não sobrevive a
--     outra mudança de hora;
--   quem espera recebe UM aviso, com a hora certa, e cancela, remarca ou falta sem pagar.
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
-- a prévia: "a0>15 a30>45!LIMITE", em minutos desde a base; ou o código
CREATE FUNCTION pg_temp.previa(_quem text, _agenda text, _min integer) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r jsonb := pg_temp.como(_quem, format('SELECT public.brizu_previa_do_atraso(%L, %L)', pg_temp.id(_agenda), _min))::jsonb;
BEGIN
  RETURN coalesce(r ->> 'code', (
    SELECT string_agg(i.nome || '>' || round(extract(epoch FROM (l ->> 'para')::timestamptz - pg_temp.t(0)) / 60)
                      || coalesce('!' || (l ->> 'impede'), ''), ' ' ORDER BY l ->> 'de')
      FROM jsonb_array_elements(r -> 'lista') AS l JOIN ids AS i ON i.id = (l ->> 'id')::uuid), 'ninguém');
END $f$;
-- grava com a lista que a prévia mostrou, ou com a que vier em _visto: 'ok', 'repetido' ou o código
CREATE FUNCTION pg_temp.atrasar(_quem text, _agenda text, _min integer, _visto jsonb DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r jsonb;
BEGIN
  IF _visto IS NULL THEN
    _visto := coalesce(pg_temp.como(_quem, format('SELECT public.brizu_previa_do_atraso(%L, %L) -> ''lista''', pg_temp.id(_agenda), _min))::jsonb, '[]');
  END IF;
  r := pg_temp.como(_quem, format('SELECT public.brizu_avisar_atraso(%L, %L, %L)', pg_temp.id(_agenda), _min, _visto))::jsonb;
  RETURN coalesce(r ->> 'code', CASE WHEN (r ->> 'idempotente')::boolean THEN 'repetido' ELSE 'ok' END);
END $f$;
-- em que minuto está cada atendimento
CREATE FUNCTION pg_temp.agenda(VARIADIC _nomes text[]) RETURNS text LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT string_agg(n || '=' || round(extract(epoch FROM a.starts_at - pg_temp.t(0)) / 60), ' ' ORDER BY o)
    FROM unnest(_nomes) WITH ORDINALITY AS x(n, o) JOIN public.appointments AS a ON a.id = pg_temp.id(n)
$f$;
-- devolve a agenda da Bia ao começo, como dono do banco
CREATE FUNCTION pg_temp.recomecar() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $f$
BEGIN
  SET LOCAL session_replication_role = replica;
  DELETE FROM private.brizu_atrasos_do_horario WHERE appointment_id IN (SELECT id FROM ids);
  DELETE FROM public.barber_schedule_blocks WHERE shop_id = pg_temp.id('loja');
  DELETE FROM public.appointment_holds WHERE shop_id = pg_temp.id('loja');
  DELETE FROM public.calendar_busy_blocks WHERE professional_id = pg_temp.id('agenda_bia');
  DELETE FROM public.appointment_status_history WHERE shop_id = pg_temp.id('loja');
  DELETE FROM public.barber_no_show_events WHERE shop_id = pg_temp.id('loja');
  DELETE FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja');
  UPDATE public.appointments AS a
     SET starts_at = pg_temp.t(m.ini), ends_at = pg_temp.t(m.ini + 30), status = 'confirmed', payment_hold_until = NULL
    FROM (VALUES ('a0', 0), ('a30', 30), ('a90', 90), ('do_caio', 0)) AS m(nome, ini)
   WHERE a.id = pg_temp.id(m.nome);
  UPDATE public.shops SET profissional_atraso = true WHERE id = pg_temp.id('loja');
  SET LOCAL session_replication_role = origin;
END $f$;
-- o que a fila leva: o atendimento e a hora nova, em minutos desde a base
CREATE FUNCTION pg_temp.na_fila(_n text, _min integer) RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT jsonb_build_array(jsonb_build_object('id', pg_temp.id(_n), 'para', pg_temp.t(_min)))
$f$;
-- um comando como dono do banco, sem passar pela API
CREATE FUNCTION pg_temp.dono(_sql text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $f$
DECLARE v text;
BEGIN
  EXECUTE _sql INTO v;
  RETURN v;
END $f$;

DO $$
DECLARE
  -- um fuso em que agora são 10 h: "hoje" não depende da hora em que a prova roda
  v_h integer := extract(hour FROM now() AT TIME ZONE 'UTC')::integer;
  v_d integer := mod(v_h - 10 + 36, 24) - 12;
  v_fuso text := CASE WHEN v_d >= 0 THEN 'Etc/GMT+' || v_d ELSE 'Etc/GMT-' || -v_d END;
  v_loja uuid; v_x uuid; q text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO relogio VALUES (date_trunc('hour', now()) + interval '2 hours');
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'bia', 'caio', 'cliente', 'estranho', 'ex', 'dona_b'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(q), 'prova-atraso-' || pg_temp.id(q) || '@teste.invalid', now());
  END LOOP;
  INSERT INTO public.shops (owner_id, ramos, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
  VALUES (pg_temp.id('dona'), ARRAY['barbearia'], 'Prova Atraso', 'prova-atraso-' || pg_temp.id('dona'), 'pro', 'active',
          now() + interval '10 days', now() + interval '10 days', v_fuso) RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.shops (owner_id, ramos, name, slug, plan, plan_status, trial_ends_at, plan_expires_at, timezone)
  VALUES (pg_temp.id('dona_b'), ARRAY['barbearia'], 'Prova Atraso B', 'prova-atraso-b-' || pg_temp.id('dona_b'), 'pro', 'active',
          now() + interval '10 days', now() + interval '10 days', v_fuso) RETURNING id INTO v_x;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('bia'), 'professional'), (v_loja, pg_temp.id('caio'), 'professional'), (v_loja, pg_temp.id('ex'), 'professional'),
    (v_x, pg_temp.id('dona_b'), 'owner') ON CONFLICT DO NOTHING;
  -- 08:00 às 20:00
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '08:00', '20:00', false FROM generate_series(0, 6) AS d;
  -- quem desiste em cima da hora paga 50%, e a janela é de 24 h
  INSERT INTO public.barber_cancellation_policies (shop_id, enabled, free_window_hours, partial_window_hours, partial_percent, no_show_percent)
  VALUES (v_loja, true, 24, 12, 50, 100);
  FOREACH q IN ARRAY ARRAY['bia', 'caio', 'ex'] LOOP
    INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, q, pg_temp.id(q), true) RETURNING id INTO v_x;
    INSERT INTO ids VALUES ('agenda_' || q, v_x);
  END LOOP;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active) VALUES (v_loja, 'Corte', 80, 30, true) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('corte', v_x);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, pg_temp.id('agenda_bia'), v_x), (v_loja, pg_temp.id('agenda_caio'), v_x);
  -- a ficha da conta 'cliente', e uma ficha sem telefone nem conta
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, user_id)
  VALUES (v_loja, 'Ana', '11955553527', pg_temp.id('cliente'), pg_temp.id('cliente')) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('ana', v_x);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Sem contato', '000') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('sem_contato', v_x);
  FOREACH q IN ARRAY ARRAY['a0', 'a30', 'a90', 'do_caio'] LOOP
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES (v_loja, CASE q WHEN 'do_caio' THEN pg_temp.id('agenda_caio') ELSE pg_temp.id('agenda_bia') END, pg_temp.id('corte'),
            CASE q WHEN 'a30' THEN pg_temp.id('sem_contato') ELSE pg_temp.id('ana') END,
            pg_temp.t(replace(replace(q, 'do_caio', '0'), 'a', '')::integer),
            pg_temp.t(replace(replace(q, 'do_caio', '0'), 'a', '')::integer + 30), 'confirmed', 80) RETURNING id INTO v_x;
    INSERT INTO ids VALUES (q, v_x);
  END LOOP;
  -- o atendimento de amanhã nunca entra
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('corte'), pg_temp.id('ana'), pg_temp.t(1440), pg_temp.t(1470), 'confirmed', 80) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('amanha', v_x);
  SET LOCAL session_replication_role = origin;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text), pg_temp.id(text), pg_temp.t(integer), pg_temp.como(text, text),
  pg_temp.previa(text, text, integer), pg_temp.atrasar(text, text, integer, jsonb), pg_temp.agenda(text[]),
  pg_temp.recomecar(), pg_temp.na_fila(text, integer), pg_temp.dono(text) TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- contraprova: enquanto está na equipe, a ficha dele abre
SELECT pg_temp.confere(pg_temp.previa('ex', 'agenda_ex', 15) = 'ninguém', 'quem ainda está na equipe devia ver a própria agenda');
RESET SESSION AUTHORIZATION;
-- sai da equipe, e a ficha continua apontando para a conta: o pior caso
SET LOCAL session_replication_role = replica;
DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('ex');
SET LOCAL session_replication_role = origin;
SET LOCAL SESSION AUTHORIZATION authenticator;

-- ---------------------------------------------------------------- quem pode
DO $$
DECLARE q text; r text; v_lista jsonb;
BEGIN
  v_lista := pg_temp.como('bia', format('SELECT public.brizu_previa_do_atraso(%L, 15) -> ''lista''', pg_temp.id('agenda_bia')))::jsonb;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'caio', 'cliente', 'estranho', 'ex', 'dona_b'] LOOP
    r := pg_temp.previa(q, 'agenda_bia', 15);
    PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', q || ' viu a prévia da Bia: ' || coalesce(r, 'nulo'));
    -- a chamada direta, com a lista verdadeira na mão
    r := pg_temp.atrasar(q, 'agenda_bia', 15, v_lista);
    PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', q || ' atrasou a agenda da Bia: ' || coalesce(r, 'nulo'));
  END LOOP;
  -- quem saiu da equipe, na ficha que ainda aponta para a conta dele
  r := pg_temp.previa('ex', 'agenda_ex', 15);
  PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', 'o ex-membro abriu a própria ficha: ' || coalesce(r, 'nulo'));
  r := pg_temp.atrasar('ex', 'agenda_ex', 15, v_lista);
  PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', 'o ex-membro gravou na própria ficha: ' || coalesce(r, 'nulo'));
  r := pg_temp.como('anonimo', format('SELECT public.brizu_previa_do_atraso(%L, 15)::text', pg_temp.id('agenda_bia')));
  PERFORM pg_temp.confere(r LIKE '42501:%', 'o visitante executou a prévia');
  r := pg_temp.como('anonimo', format('SELECT public.brizu_avisar_atraso(%L, 15, ''[]'')::text', pg_temp.id('agenda_bia')));
  PERFORM pg_temp.confere(r LIKE '42501:%', 'o visitante executou a gravação');
  FOREACH q IN ARRAY ARRAY['bia', 'dona', 'anonimo'] LOOP
    r := pg_temp.como(q, format('SELECT public.brizu_aviso_do_atraso(%L)::text', pg_temp.na_fila('a0', 0)));
    PERFORM pg_temp.confere(r LIKE '42501:%', q || ' leu o telefone do cliente pela entrega do aviso');
    r := pg_temp.como(q, format('SELECT public.brizu_anotar_aviso_do_atraso(%L, ''enviado'')::text', pg_temp.na_fila('a0', 0)));
    PERFORM pg_temp.confere(r LIKE '42501:%', q || ' anotou um aviso');
    r := pg_temp.como(q, 'SELECT count(*)::text FROM private.brizu_atrasos_do_horario');
    PERFORM pg_temp.confere(r LIKE '42501:%', q || ' leu a tabela dos atrasos');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.agenda('a0', 'a30', 'a90') = 'a0=0 a30=30 a90=90', 'uma recusa mexeu na agenda');
END $$;

-- ---------------------------------------------------------------- a chave
DO $$
DECLARE q text; r text;
BEGIN
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'bia', 'cliente', 'estranho', 'ex', 'dona_b'] LOOP
    r := pg_temp.como(q, format('SELECT public.brizu_definir_chaves_do_profissional(%L, _atraso => false) ->> ''code''', pg_temp.id('loja')));
    PERFORM pg_temp.confere(r = 'SEM_PERMISSAO', q || ' desligou a chave: ' || coalesce(r, 'nulo'));
  END LOOP;
  FOREACH q IN ARRAY ARRAY['dona', 'admin'] LOOP
    r := pg_temp.como(q, format('WITH u AS (UPDATE public.shops SET profissional_atraso = false WHERE id = %L RETURNING 1) SELECT count(*)::text FROM u', pg_temp.id('loja')));
    PERFORM pg_temp.confere(r LIKE '42501:%' OR r = '0', q || ' mudou a chave direto na tabela: ' || coalesce(r, 'nulo'));
  END LOOP;
  FOREACH q IN ARRAY ARRAY['dona', 'socia'] LOOP
    r := pg_temp.como(q, format('SELECT public.brizu_definir_chaves_do_profissional(%L, _atraso => false) ->> ''atraso''', pg_temp.id('loja')));
    PERFORM pg_temp.confere(r = 'false', q || ' não desligou a chave');
    PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', 15) = 'DESLIGADO', 'a prévia abriu com a chave desligada');
    PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15, '[{}]') = 'DESLIGADO', 'gravou com a chave desligada');
    PERFORM pg_temp.recomecar();
  END LOOP;
  -- a chamada do app antigo, com quatro parâmetros, continua valendo e não mexe nesta chave
  r := pg_temp.como('dona', format('SELECT public.brizu_definir_chaves_do_profissional(%L, true, false, true) ->> ''atraso''', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = 'true', 'a chamada antiga mexeu na chave do atraso');
END $$;

-- ---------------------------------------------------------------- a conta e o que impede
DO $$
DECLARE q text; r text; v_bloco text := 'INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, reason) VALUES (%L, %L, %L, %L, ''x'', %L) RETURNING ''''';
BEGIN
  PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', 15) = 'a0>15 a30>45', 'quem tem folga não anda: ' || pg_temp.previa('bia', 'agenda_bia', 15));
  -- com 30 min o segundo termina às 90, encostado no terceiro
  PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', 30) = 'a0>30 a30>60', '30 min: ' || pg_temp.previa('bia', 'agenda_bia', 30));
  FOREACH r IN ARRAY ARRAY['5', '0', '-10', '45'] LOOP
    PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', r::integer) = 'MINUTOS', 'aceitou ' || r || ' minutos');
    PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', r::integer, '[{}]') = 'MINUTOS', 'gravou ' || r || ' minutos');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', NULL) = 'MINUTOS', 'aceitou minuto vazio');

  -- outra pessoa está pagando por um pedaço do trecho novo
  PERFORM pg_temp.dono(format('INSERT INTO public.appointment_holds (shop_id, professional_id, held_by, starts_at, ends_at, expires_at) VALUES (%L, %L, %L, %L, %L, now() + interval ''10 minutes'') RETURNING ''''',
    pg_temp.id('loja'), pg_temp.id('agenda_bia'), pg_temp.id('estranho'), pg_temp.t(60), pg_temp.t(80)));
  PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', 15) = 'a0>15 a30>45!PAGAMENTO', 'reserva sendo paga: ' || pg_temp.previa('bia', 'agenda_bia', 15));
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15) = 'NAO_CABE', 'passou por cima de reserva sendo paga');
  PERFORM pg_temp.recomecar();
  -- o próprio atendimento espera o pagamento
  PERFORM pg_temp.dono(format('UPDATE public.appointments SET payment_hold_until = now() + interval ''10 minutes'' WHERE id = %L RETURNING ''''', pg_temp.id('a0')));
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15) = 'NAO_CABE', 'moveu quem ainda está pagando');
  PERFORM pg_temp.recomecar();
  -- bloqueio dela, bloqueio do estabelecimento inteiro e compromisso do Google
  PERFORM pg_temp.dono(format(v_bloco, pg_temp.id('loja'), pg_temp.id('agenda_bia'), pg_temp.t(60), pg_temp.t(70), NULL));
  PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', 15) = 'a0>15 a30>45!BLOQUEADO', 'bloqueio dela');
  PERFORM pg_temp.recomecar();
  PERFORM pg_temp.dono(format(v_bloco, pg_temp.id('loja'), NULL, pg_temp.t(60), pg_temp.t(70), 'feriado'));
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15) = 'NAO_CABE', 'passou por cima do bloqueio do estabelecimento');
  PERFORM pg_temp.recomecar();
  PERFORM pg_temp.dono(format(v_bloco, pg_temp.id('loja'), pg_temp.id('agenda_bia'), pg_temp.t(60), pg_temp.t(70), 'gcal:x'));
  PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', 15) = 'a0>15 a30>45!GOOGLE', 'compromisso do Google');
  PERFORM pg_temp.recomecar();
END $$;
-- concluído antes da hora continua ocupando o lugar
RESET SESSION AUTHORIZATION;
SET LOCAL session_replication_role = replica;
UPDATE public.appointments SET status = 'completed' WHERE id = pg_temp.id('a30');
SET LOCAL session_replication_role = origin;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', 15) = 'a0>15!OCUPADO', 'por cima do concluído: ' || pg_temp.previa('bia', 'agenda_bia', 15));
  PERFORM pg_temp.recomecar();
END $$;
-- o intervalo e o fechamento
RESET SESSION AUTHORIZATION;
UPDATE public.business_hours SET break_start = '13:10', break_end = '14:00' WHERE shop_id = pg_temp.id('loja');
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', 15) = 'a0>15 a30>45!FORA_DO_EXPEDIENTE', 'invadiu o intervalo: ' || pg_temp.previa('bia', 'agenda_bia', 15));
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15) = 'NAO_CABE', 'gravou por cima do intervalo');
  PERFORM pg_temp.confere(pg_temp.agenda('a0', 'a30', 'a90') = 'a0=0 a30=30 a90=90', 'moveu parte da lista');
END $$;
RESET SESSION AUTHORIZATION;
UPDATE public.business_hours SET break_start = NULL, break_end = NULL, closes_at = '13:10' WHERE shop_id = pg_temp.id('loja');
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', 15) = 'a0>15 a30>45!FORA_DO_EXPEDIENTE', 'passou do fechamento');
END $$;
RESET SESSION AUTHORIZATION;
UPDATE public.business_hours SET closes_at = '20:00' WHERE shop_id = pg_temp.id('loja');
SET LOCAL SESSION AUTHORIZATION authenticator;

-- ---------------------------------------------------------------- a gravação
DO $$
DECLARE r text; v_lista jsonb; v_falsa jsonb;
BEGIN
  v_lista := pg_temp.como('bia', format('SELECT public.brizu_previa_do_atraso(%L, 15) -> ''lista''', pg_temp.id('agenda_bia')))::jsonb;
  PERFORM pg_temp.confere(v_lista::text NOT LIKE '%5553527%', 'a prévia mostrou o telefone do cliente');
  PERFORM pg_temp.confere((v_lista -> 0 ->> 'tem_como_avisar')::boolean AND NOT (v_lista -> 1 ->> 'tem_como_avisar')::boolean, 'quem tem como ser avisado');
  PERFORM pg_temp.confere(v_lista -> 0 ->> 'cliente' = 'Ana', 'a prévia não diz quem é');

  -- lista inventada: hora trocada, atendimento de outro, um a menos, vazia
  v_falsa := jsonb_set(v_lista, '{0,para}', to_jsonb(pg_temp.t(120)));
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15, v_falsa) = 'LISTA_MUDOU', 'aceitou hora inventada');
  v_falsa := jsonb_set(v_lista, '{0,id}', to_jsonb(pg_temp.id('do_caio')));
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15, v_falsa) = 'LISTA_MUDOU', 'aceitou o atendimento do Caio');
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15, v_lista - 1) = 'LISTA_MUDOU', 'aceitou lista incompleta');
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15, '[]') = 'LISTA', 'aceitou lista vazia');
  PERFORM pg_temp.confere(pg_temp.agenda('a0', 'a30', 'a90', 'do_caio') = 'a0=0 a30=30 a90=90 do_caio=0', 'a lista inventada mexeu na agenda');

  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15, v_lista) = 'ok', 'a gravação boa foi recusada');
  PERFORM pg_temp.confere(pg_temp.agenda('a0', 'a30', 'a90', 'do_caio', 'amanha') = 'a0=15 a30=45 a90=90 do_caio=0 amanha=1440', 'a agenda depois: ' || pg_temp.agenda('a0', 'a30', 'a90', 'do_caio', 'amanha'));
  -- o toque duplo não empurra de novo
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15, v_lista) = 'repetido', 'o toque duplo não foi reconhecido');
  PERFORM pg_temp.confere(pg_temp.agenda('a0', 'a30') = 'a0=15 a30=45', 'o toque duplo empurrou de novo');
END $$;
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere((SELECT count(*) = 2 AND bool_and(h.feito_por = pg_temp.id('bia') AND h.origem = 'equipe' AND h.motivo = 'atraso de 15 min')
                             FROM public.appointment_status_history AS h WHERE h.shop_id = pg_temp.id('loja') AND h.evento = 'horario'), 'autor e motivo no histórico');
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(b.pelo_profissional AND b.starts_at = pg_temp.t(0) AND b.ends_at = pg_temp.t(15) AND b.title = 'Atraso')
                             FROM public.barber_schedule_blocks AS b WHERE b.shop_id = pg_temp.id('loja')), 'o trecho que sobrou não foi fechado');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja') AND channel = 'push') = 0, 'o aviso genérico do aparelho saiu');
  PERFORM pg_temp.confere((SELECT count(*) = 2 AND bool_and(next_attempt_at > now()) FROM public.outbox_events
                            WHERE tenant_id = pg_temp.id('loja') AND channel = 'atraso' AND status = 'PENDING'), 'uma linha de aviso por cliente');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.outbox_events WHERE tenant_id = pg_temp.id('loja') AND channel = 'google_sync') = 2, 'o Google não foi atualizado');
  PERFORM pg_temp.confere((SELECT array_agg(t.aviso ORDER BY a.starts_at) = ARRAY['pendente', 'sem_canal']
                             FROM private.brizu_atrasos_do_horario AS t JOIN public.appointments AS a ON a.id = t.appointment_id), 'quem não tem como ser avisado');
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;

-- ---------------------------------------------------------------- um aviso por cliente, com a hora certa
DO $$
DECLARE r text;
  v_ler text := 'SELECT round(extract(epoch FROM (x -> ''horarios'' -> 0 ->> ''de'')::timestamptz - %L::timestamptz) / 60)::text FROM public.brizu_aviso_do_atraso(%L) AS x';
  v_anotar text := 'SELECT public.brizu_anotar_aviso_do_atraso(%L, ''enviado'')::text';
BEGIN
  r := pg_temp.como('servidor', format('SELECT x ->> ''telefone'' FROM public.brizu_aviso_do_atraso(%L) AS x', pg_temp.na_fila('a0', 15)));
  PERFORM pg_temp.confere(r = '11955553527', 'a entrega não tem o telefone: ' || coalesce(r, 'nulo'));
  -- outro ajuste antes de o primeiro aviso sair: o primeiro se cala, o segundo conta desde a hora original
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 10) = 'ok', 'o segundo ajuste');
  PERFORM pg_temp.confere(pg_temp.agenda('a0', 'a30', 'a90') = 'a0=25 a30=55 a90=90', 'dois ajustes: ' || pg_temp.agenda('a0', 'a30', 'a90'));
  PERFORM pg_temp.confere(pg_temp.como('servidor', format(v_ler, pg_temp.t(0), pg_temp.na_fila('a0', 15))) IS NULL, 'o aviso velho falaria de uma hora que já não vale');
  PERFORM pg_temp.confere(pg_temp.como('servidor', format(v_ler, pg_temp.t(0), pg_temp.na_fila('a0', 25))) = '0', 'a hora antiga do aviso');
  -- somados, passariam de 30 min; o terceiro entra na conta: o segundo iria das 65 às 95, por cima dele (às 90)
  PERFORM pg_temp.confere(pg_temp.previa('bia', 'agenda_bia', 10) = 'a0>35!LIMITE a30>65!LIMITE a90>95', 'o limite somado: ' || pg_temp.previa('bia', 'agenda_bia', 10));
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 10) = 'NAO_CABE', 'ajustes seguidos passaram de 30 min');
  -- depois de avisado, a hora antiga passa a ser a que o cliente recebeu
  PERFORM pg_temp.como('servidor', format(v_anotar, pg_temp.na_fila('a0', 25)));
  PERFORM pg_temp.confere(pg_temp.como('servidor', format(v_ler, pg_temp.t(0), pg_temp.na_fila('a0', 25))) = '25', 'a hora que o cliente soube');
END $$;

-- ---------------------------------------------------------------- dois atendimentos da mesma pessoa: um aviso, com os dois horários
SELECT pg_temp.recomecar();
RESET SESSION AUTHORIZATION;
SET LOCAL session_replication_role = replica;
-- um marcado por ela, com a conta dela; o outro, pela recepção
UPDATE public.appointments SET client_id = pg_temp.id('ana'), agendado_por = pg_temp.id('cliente') WHERE id = pg_temp.id('a30');
SET LOCAL session_replication_role = origin;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE v_fila jsonb; v_da_fila text := format('FROM public.outbox_events WHERE tenant_id = %L AND channel = ''atraso''', pg_temp.id('loja'));
BEGIN
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15) = 'ok', 'ajuste com dois atendimentos da mesma pessoa');
  PERFORM pg_temp.confere(pg_temp.dono('SELECT count(*)::text ' || v_da_fila) = '1', 'a mesma pessoa receberia dois avisos');
  v_fila := pg_temp.dono('SELECT payload ->> ''horarios'' ' || v_da_fila)::jsonb;
  PERFORM pg_temp.confere(v_fila = pg_temp.na_fila('a0', 15) || pg_temp.na_fila('a30', 45), 'o aviso não leva os dois horários: ' || v_fila::text);
  -- ela cancela o primeiro antes de o aviso sair: o segundo continua avisado
  PERFORM pg_temp.dono(format('UPDATE public.appointments SET status = ''canceled'' WHERE id = %L RETURNING ''''', pg_temp.id('a0')));
  PERFORM pg_temp.confere(pg_temp.como('servidor', format('SELECT (x ->> ''atendimento'') || ''/'' || jsonb_array_length(x -> ''horarios'') FROM public.brizu_aviso_do_atraso(%L) AS x', v_fila))
                          = pg_temp.id('a30') || '/1', 'o segundo horário ficou sem aviso');
  PERFORM pg_temp.recomecar();
END $$;
RESET SESSION AUTHORIZATION;
SET LOCAL session_replication_role = replica;
UPDATE public.appointments SET client_id = pg_temp.id('sem_contato'), agendado_por = NULL WHERE id = pg_temp.id('a30');
SET LOCAL session_replication_role = origin;
SET LOCAL SESSION AUTHORIZATION authenticator;

-- ---------------------------------------------------------------- o cliente não perde nada
DO $$
DECLARE r text;
  v_taxa text := 'SELECT cobra || ''/'' || percentual FROM public.politica_de_cancelamento_do_agendamento(%L)';
BEGIN
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15) = 'ok', 'ajuste antes da conta da taxa');
  -- a0 e a90 são da mesma cliente: um foi movido, o outro é a contraprova
  PERFORM pg_temp.confere(pg_temp.como('cliente', format(v_taxa, pg_temp.id('a0'))) = 'false/0', 'quem foi movido pagaria: ' || pg_temp.como('cliente', format(v_taxa, pg_temp.id('a0'))));
  PERFORM pg_temp.confere(pg_temp.como('cliente', format(v_taxa, pg_temp.id('a90'))) = 'true/100', 'contraprova: quem não foi movido segue a política');
  r := pg_temp.como('cliente', format('SELECT coalesce(error, ''ok'') FROM public.reschedule_appointment_authorized(%L, %L)', pg_temp.id('a90'), pg_temp.t(180)));
  PERFORM pg_temp.confere(r = 'reschedule_window_closed', 'contraprova: a janela devia valer: ' || coalesce(r, 'nulo'));
  r := pg_temp.como('cliente', format('SELECT coalesce(error, ''ok'') FROM public.reschedule_appointment_authorized(%L, %L)', pg_temp.id('a0'), pg_temp.t(180)));
  PERFORM pg_temp.confere(r = 'ok', 'quem foi movido não conseguiu remarcar: ' || coalesce(r, 'nulo'));
  -- uma vez só: remarcado, volta à regra normal
  PERFORM pg_temp.confere(pg_temp.como('cliente', format(v_taxa, pg_temp.id('a0'))) = 'true/100', 'a isenção sobreviveu à remarcação');
  r := pg_temp.como('cliente', format('SELECT coalesce(error, ''ok'') FROM public.reschedule_appointment_authorized(%L, %L)', pg_temp.id('a0'), pg_temp.t(240)));
  PERFORM pg_temp.confere(r = 'reschedule_window_closed', 'remarcou duas vezes de graça: ' || coalesce(r, 'nulo'));

  -- a equipe tira da hora e devolve à MESMA hora: não é mais atraso
  PERFORM pg_temp.recomecar();
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15) = 'ok', 'novo ajuste');
  PERFORM pg_temp.dono(format('UPDATE public.appointments SET starts_at = %L, ends_at = %L WHERE id = %L RETURNING ''''', pg_temp.t(200), pg_temp.t(230), pg_temp.id('a0')));
  PERFORM pg_temp.dono(format('UPDATE public.appointments SET starts_at = %L, ends_at = %L WHERE id = %L RETURNING ''''', pg_temp.t(15), pg_temp.t(45), pg_temp.id('a0')));
  PERFORM pg_temp.confere(pg_temp.como('cliente', format(v_taxa, pg_temp.id('a0'))) = 'true/100', 'a isenção renasceu na mesma hora');

  -- a falta: registrada, sem cobrança; e a contraprova cobra
  PERFORM pg_temp.recomecar();
  PERFORM pg_temp.confere(pg_temp.atrasar('bia', 'agenda_bia', 15) = 'ok', 'ajuste antes da falta');
  r := pg_temp.como('recepcao', format('SELECT (x ->> ''ok'') || ''/'' || (x ->> ''charge_amount'')::numeric::integer FROM public.brizu_mudar_status_atendimento(%L, ''no_show'') AS x', pg_temp.id('a0')));
  PERFORM pg_temp.confere(r = 'true/0', 'a falta de quem foi movido cobrou: ' || coalesce(r, 'nulo'));
  r := pg_temp.como('recepcao', format('SELECT (x ->> ''ok'') || ''/'' || (x ->> ''charge_amount'')::numeric::integer FROM public.brizu_mudar_status_atendimento(%L, ''no_show'') AS x', pg_temp.id('a90')));
  PERFORM pg_temp.confere(r = 'true/80', 'contraprova: a falta comum cobra: ' || coalesce(r, 'nulo'));
  PERFORM pg_temp.confere(pg_temp.dono(format('SELECT charge_status FROM public.barber_no_show_events WHERE appointment_id = %L', pg_temp.id('a0'))) = 'waived', 'a falta de quem foi movido não nasceu dispensada');
  -- cancelado: o aviso que estava na fila se cala
  PERFORM pg_temp.confere(pg_temp.como('servidor', format('SELECT public.brizu_aviso_do_atraso(%L)::text', pg_temp.na_fila('a0', 15))) IS NULL, 'avisaria quem já não tem horário');
END $$;

RESET SESSION AUTHORIZATION;

ROLLBACK;
