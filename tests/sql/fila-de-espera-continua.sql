-- Lista de espera que continua (migração 20261124003417, R62 A3): quem é avisado da vaga que um cancelamento abriu.
--   cada pessoa é avisada uma vez por vaga (a repetição da fila devolve as mesmas; a chave do envio não dobra) e continua aguardando; a vaga seguinte chega a ela de novo;
--   não avisa quem não pediu aquilo (serviço, profissional, janela), quem acabou de desmarcar, quem já reservou, nem quem
--     foi avisado há menos de uma hora; não oferece vaga ocupada, segurada, bloqueada, passada, nem com plano vencido;
--   só o servidor escolhe; com o plano vencido a equipe tira alguém da lista e não põe ninguém.
--   a mesma pessoa em duas linhas recebe um aviso só; duas vagas ao mesmo tempo: caso 7 de
--     bloqueio-semanal-concorrencia.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- quem foi avisado da vaga, em ordem alfabética
CREATE FUNCTION pg_temp.avisados(_vaga text, _loja text DEFAULT 'loja') RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(o.nome, ',' ORDER BY o.nome), 'ninguém')
    FROM public.brizu_ofertas_da_vaga(pg_temp.id(_loja), pg_temp.id(_vaga)) AS o
$f$;
-- esquece o último aviso, para o próximo caso não depender da espera de uma hora
CREATE FUNCTION pg_temp.passa_uma_hora() RETURNS void LANGUAGE sql AS $f$
  UPDATE public.barber_waiting_list SET offered_at = offered_at - interval '61 minutes' WHERE offered_at IS NOT NULL
$f$;
-- roda como a pessoa; devolve quantas linhas mudaram ou o código da recusa
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text; n bigint;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql; GET DIAGNOSTICS n = ROW_COUNT; v := n::text;
  EXCEPTION WHEN insufficient_privilege THEN v := SQLSTATE;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

DO $$
DECLARE
  v_loja uuid; v_ro uuid; v_x uuid; q text; v_hora timestamptz := date_trunc('hour', now()) + interval '3 days';
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'recepcao', 'bia', 'caio'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email) VALUES (pg_temp.id(q), 'prova-fila-' || pg_temp.id(q) || '@teste.invalid');
  END LOOP;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Fila', 'prova-fila-' || pg_temp.id('dona'), now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Fila RO', 'prova-fila-ro-' || pg_temp.id('dona'), now() - interval '60 days', 'America/Sao_Paulo') RETURNING id INTO v_ro;
  INSERT INTO ids VALUES ('loja', v_loja), ('loja_ro', v_ro);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT l, pg_temp.id(u), r::public.member_role FROM unnest(ARRAY[v_loja, v_ro]) AS l,
         (VALUES ('dona', 'owner'), ('recepcao', 'reception'), ('bia', 'professional')) AS p(u, r)
  ON CONFLICT DO NOTHING;
  FOREACH q IN ARRAY ARRAY['bia', 'caio'] LOOP
    INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, q, pg_temp.id(q)) RETURNING id INTO v_x;
    INSERT INTO ids VALUES ('agenda_' || q, v_x);
  END LOOP;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_ro, 'RO') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('agenda_ro', v_x);
  INSERT INTO public.services (shop_id, name, duration_minutes, price) VALUES (v_loja, 'Curto', 30, 50) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('curto', v_x);
  INSERT INTO public.services (shop_id, name, duration_minutes, price) VALUES (v_loja, 'Longo', 120, 90) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('longo', v_x);
  INSERT INTO public.services (shop_id, name, duration_minutes, price) VALUES (v_loja, 'Só do Caio', 30, 50) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('do_caio', v_x);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES
    (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('curto')), (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('longo')),
    (v_loja, pg_temp.id('agenda_caio'), pg_temp.id('do_caio'));
  -- um cliente por situação; o nome diz qual
  FOREACH q IN ARRAY ARRAY['A qualquer', 'B curto', 'C bia', 'x longo', 'x so caio', 'x com caio', 'x outro dia', 'x desmarcou', 'x cancelada', 'x bloqueado'] LOOP
    INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, q, '119' || lpad((abs(hashtext(q)) % 100000000)::text, 8, '0')) RETURNING id INTO v_x;
    INSERT INTO ids VALUES (q, v_x);
    INSERT INTO public.barber_waiting_list (shop_id, client_id, service_id, professional_id, window_start, window_end, status, created_at)
    VALUES (v_loja, v_x,
            CASE q WHEN 'B curto' THEN pg_temp.id('curto') WHEN 'x longo' THEN pg_temp.id('longo') WHEN 'x so caio' THEN pg_temp.id('do_caio') END,
            CASE q WHEN 'C bia' THEN pg_temp.id('agenda_bia') WHEN 'x com caio' THEN pg_temp.id('agenda_caio') END,
            v_hora - interval '1 hour' + CASE WHEN q = 'x outro dia' THEN interval '5 days' ELSE interval '0' END,
            v_hora + interval '12 hours' + CASE WHEN q = 'x outro dia' THEN interval '5 days' ELSE interval '0' END,
            CASE WHEN q = 'x cancelada' THEN 'canceled' ELSE 'waiting' END, now() - interval '1 day');
  END LOOP;
  -- número bloqueado pela gerência (3436): nunca é escolhido, em vaga nenhuma
  INSERT INTO private.brizu_bloqueio_da_ficha (client_id, motivo, vale_ate)
  VALUES (pg_temp.id('x bloqueado'), 'faltas', now() + interval '30 days');
  -- vagas de 1 hora abertas na agenda da Bia, uma já passada e uma no estabelecimento com plano vencido
  FOR i IN 0..5 LOOP
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('curto'), pg_temp.id('x desmarcou'),
            v_hora + make_interval(hours => i), v_hora + make_interval(hours => i + 1), 'canceled', 50) RETURNING id INTO v_x;
    INSERT INTO ids VALUES ('vaga' || i, v_x);
  END LOOP;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, pg_temp.id('agenda_bia'), pg_temp.id('curto'), pg_temp.id('x desmarcou'), now() - interval '2 hours', now() - interval '1 hour', 'canceled', 50) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('passada', v_x);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_ro, 'Espera RO', '11955550001') RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('espera_ro', v_x);
  INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end) VALUES (v_ro, v_x, v_hora - interval '1 hour', v_hora + interval '9 hours');
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_ro, 'Serviço', 50, 60) RETURNING id INTO v_x;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_ro, pg_temp.id('agenda_ro'), v_x, NULL, v_hora, v_hora + interval '1 hour', 'canceled', 50) RETURNING id INTO v_x;
  INSERT INTO ids VALUES ('vaga_ro', v_x);
  SET LOCAL session_replication_role = origin;
END $$;

DO $$
DECLARE r text; v_ini timestamptz; n int;
BEGIN
  PERFORM pg_temp.confere(pg_temp.avisados('vaga0') = 'A qualquer,B curto,C bia', 'primeira vaga');
  PERFORM pg_temp.confere((SELECT count(*) = 3 AND bool_and(status = 'waiting') FROM public.barber_waiting_list WHERE offered_appointment_id = pg_temp.id('vaga0')),
                          'quem foi avisado deveria continuar aguardando');
  PERFORM pg_temp.confere(pg_temp.avisados('vaga0') = 'A qualquer,B curto,C bia', 'a repetição da fila tem de devolver as mesmas pessoas');
  PERFORM pg_temp.confere(pg_temp.avisados('vaga1') = 'ninguém', 'dois avisos na mesma hora');
  PERFORM pg_temp.passa_uma_hora();
  PERFORM pg_temp.confere(pg_temp.avisados('vaga0') = 'ninguém', 'a mesma vaga duas vezes, uma hora depois');
  PERFORM pg_temp.confere(pg_temp.avisados('vaga1') = 'A qualquer,B curto,C bia', 'a vaga seguinte não chegou a quem já tinha sido avisado');
  -- ficha arquivada depois de escolhida: a repetição da fila já não a devolve
  SET LOCAL session_replication_role = replica;
  UPDATE public.clients SET archived_at = now() WHERE id = pg_temp.id('C bia');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.avisados('vaga1') = 'A qualquer,B curto', 'avisou ficha arquivada');
  SET LOCAL session_replication_role = replica;
  UPDATE public.clients SET archived_at = NULL WHERE id = pg_temp.id('C bia');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.passa_uma_hora();

  -- vaga que já não existe
  PERFORM pg_temp.confere(pg_temp.avisados('passada') = 'ninguém', 'ofereceu vaga passada');
  SELECT starts_at INTO v_ini FROM public.appointments WHERE id = pg_temp.id('vaga2');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title) VALUES (pg_temp.id('loja'), NULL, v_ini, v_ini + interval '30 minutes', 'fechado');
  INSERT INTO public.appointment_holds (shop_id, professional_id, held_by, starts_at, ends_at, expires_at)
  VALUES (pg_temp.id('loja'), pg_temp.id('agenda_bia'), pg_temp.id('dona'), v_ini + interval '1 hour', v_ini + interval '2 hours', now() + interval '10 minutes');
  -- a C, que espera a Bia, marcou com o Caio: continua esperando a Bia
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('agenda_caio'), pg_temp.id('do_caio'), pg_temp.id('C bia'), v_ini, v_ini + interval '30 minutes', 'confirmed', 50);
  -- A qualquer reserva justamente a vaga 4: a vaga some e ela sai da vez
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('agenda_bia'), pg_temp.id('curto'), pg_temp.id('A qualquer'), v_ini + interval '2 hours', v_ini + interval '150 minutes', 'confirmed', 50);
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(pg_temp.avisados('vaga2') = 'ninguém', 'ofereceu vaga bloqueada');
  PERFORM pg_temp.confere(pg_temp.avisados('vaga3') = 'ninguém', 'ofereceu vaga segurada por um pagamento');
  PERFORM pg_temp.confere(pg_temp.avisados('vaga4') = 'ninguém', 'ofereceu vaga já ocupada');
  PERFORM pg_temp.confere(pg_temp.avisados('vaga5') = 'B curto,C bia', 'avisou quem já reservou, ou deixou de avisar os outros');
  PERFORM pg_temp.confere(pg_temp.avisados('vaga_ro', 'loja_ro') = 'ninguém', 'ofereceu vaga com o plano vencido');
  PERFORM pg_temp.confere(pg_temp.avisados('vaga5', 'loja_ro') = 'ninguém', 'aceitou vaga de outro estabelecimento');

END $$;

-- a porta da API, como o app entra: para quem é o dono do banco o plano vencido não vale
CREATE FUNCTION pg_temp.suspende(_sim boolean) RETURNS void LANGUAGE sql SECURITY DEFINER AS $f$
  UPDATE public.shops SET suspensa_em = CASE WHEN _sim THEN now() END WHERE id = pg_temp.id('loja_ro')
$f$;
GRANT SELECT ON ids TO PUBLIC;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r text;
BEGIN
  -- quem reservou aparece na tela da equipe; o profissional não lê a lista
  r := pg_temp.como('recepcao', format('SELECT * FROM public.brizu_fila_quem_reservou(%L)', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = '1', 'a recepção deveria ver uma reserva: ' || r);
  r := pg_temp.como('bia', format('SELECT * FROM public.brizu_fila_quem_reservou(%L)', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = '0', 'o profissional leu a lista: ' || r);
  -- o Caio tem conta e não é da equipe
  r := pg_temp.como('caio', format('SELECT * FROM public.brizu_fila_quem_reservou(%L)', pg_temp.id('loja')));
  PERFORM pg_temp.confere(r = '0', 'quem não é da equipe leu a lista: ' || r);
  r := pg_temp.como('dona', format('SELECT * FROM public.brizu_ofertas_da_vaga(%L, %L)', pg_temp.id('loja'), pg_temp.id('vaga5')));
  PERFORM pg_temp.confere(r = '42501', 'a sessão escolheu quem avisar: ' || r);

  -- plano vencido: entrar não, sair sim; quem é só profissional não tira ninguém
  r := pg_temp.como('recepcao', format('INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end) VALUES (%L, %L, now(), now() + interval ''1 day'')', pg_temp.id('loja_ro'), pg_temp.id('espera_ro')));
  PERFORM pg_temp.confere(r = '42501', 'plano vencido pôs alguém na lista: ' || r);
  r := pg_temp.como('bia', format('DELETE FROM public.barber_waiting_list WHERE shop_id = %L', pg_temp.id('loja_ro')));
  PERFORM pg_temp.confere(r = '0', 'o profissional tirou alguém da lista: ' || r);
  PERFORM pg_temp.suspende(true);
  r := pg_temp.como('recepcao', format('DELETE FROM public.barber_waiting_list WHERE shop_id = %L', pg_temp.id('loja_ro')));
  PERFORM pg_temp.confere(r = '0', 'estabelecimento suspenso mexeu na lista: ' || r);
  PERFORM pg_temp.suspende(false);
  r := pg_temp.como('recepcao', format('DELETE FROM public.barber_waiting_list WHERE shop_id = %L', pg_temp.id('loja_ro')));
  PERFORM pg_temp.confere(r = '1', 'com o plano vencido a recepção não tirou da lista: ' || r);
  r := pg_temp.como('recepcao', format('INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end) VALUES (%L, %L, now(), now() + interval ''1 day'')', pg_temp.id('loja'), pg_temp.id('B curto')));
  PERFORM pg_temp.confere(r = '1', 'com o plano em dia a recepção não pôs na lista: ' || r);
END $$;
RESET SESSION AUTHORIZATION;

DO $$
DECLARE v_ini timestamptz;
BEGIN
  SELECT starts_at INTO v_ini FROM public.appointments WHERE id = pg_temp.id('vaga2');
  -- cinco por vaga, e quem nunca foi avisado passa na frente
  DELETE FROM public.barber_schedule_blocks WHERE shop_id = pg_temp.id('loja');
  DELETE FROM public.barber_waiting_list WHERE shop_id = pg_temp.id('loja');
  SET LOCAL session_replication_role = replica;
  FOR i IN 1..7 LOOP
    INSERT INTO public.clients (id, shop_id, name, phone) VALUES (gen_random_uuid(), pg_temp.id('loja'), 'F' || i, '1196666000' || i);
  END LOOP;
  INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end, created_at, offered_at)
  SELECT c.shop_id, c.id, v_ini - interval '1 hour', v_ini + interval '9 hours', now() - interval '1 day' + (right(c.name, 1) || ' minutes')::interval,
         CASE WHEN c.name IN ('F1', 'F2') THEN now() - interval '5 hours' END
    FROM public.clients AS c WHERE c.shop_id = pg_temp.id('loja') AND c.name ~ '^F[1-7]$';
  -- a F7 já tinha outro atendimento nesse mesmo momento: não é avisada desta vaga, e a vez passa para a F1
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at)
  SELECT c.shop_id, pg_temp.id('agenda_caio'), pg_temp.id('do_caio'), c.id, v_ini + interval '30 minutes', v_ini + interval '1 hour', 'confirmed', 50, now() - interval '2 days'
    FROM public.clients AS c WHERE c.shop_id = pg_temp.id('loja') AND c.name = 'F7';
  SET LOCAL session_replication_role = origin;
  -- a F3 está na lista duas vezes: recebe um aviso só
  INSERT INTO public.barber_waiting_list (shop_id, client_id, window_start, window_end)
  SELECT c.shop_id, c.id, v_ini - interval '1 hour', v_ini + interval '9 hours'
    FROM public.clients AS c WHERE c.shop_id = pg_temp.id('loja') AND c.name = 'F3';
  PERFORM pg_temp.confere(pg_temp.avisados('vaga2') = 'F1,F3,F4,F5,F6', 'a ordem ou o limite de cinco');
  PERFORM pg_temp.confere(pg_temp.avisados('vaga5') = 'F2,F7', 'quem ficou de fora (e só) deveria ser avisado na vaga seguinte');
  RAISE NOTICE 'OK: lista de espera que continua';
END $$;

ROLLBACK;
