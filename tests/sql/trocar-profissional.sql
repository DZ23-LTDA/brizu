-- Trocar o profissional do atendimento (A1b, migração 20261124003025), por papel, pela API de verdade.
--   brizu_mover_atendimento: o destino precisa ATENDER o serviço (professional_services, a regra das reservas);
--     código PROFISSIONAL_NAO_ATENDE; destino inativo ou de outra loja: PROFISSIONAL_INVALIDO; conflito de horário
--     do destino: HORARIO_OCUPADO; o profissional (dono ou colega) não troca; loja sem NENHUM vínculo cadastrado não atende nada (mesma regra das reservas); mesmo
--     profissional e mesmo horário segue idempotente;
--   brizu_historico_do_atendimento: o evento de horário traz os NOMES do profissional de antes e de depois e se o
--     horário também mudou.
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
  v_dona uuid := gen_random_uuid(); v_recep uuid := gen_random_uuid(); v_beto_u uuid := gen_random_uuid();
  v_colega_u uuid := gen_random_uuid(); v_dona_b uuid := gen_random_uuid(); v_dona_s uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_loja_s uuid;
  v_beto uuid; v_colega uuid; v_cris uuid; v_dani uuid; v_eli uuid; v_fabi uuid; v_gui uuid; v_hugo uuid;
  v_corte uuid; v_barba uuid; v_corte_s uuid; v_cli uuid; v_cli_s uuid; v_amanha timestamptz;
  v_id uuid; x record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-troca-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_recep, v_beto_u, v_colega_u, v_dona_b, v_dona_s]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova troca A', 'prova-troca-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova troca B', 'prova-troca-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  -- loja S: nenhum vínculo profissional-serviço cadastrado
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_s, 'Prova troca S', 'prova-troca-s-' || replace(v_dona_s::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_s;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_recep, 'reception'), (v_loja, v_beto_u, 'professional'),
    (v_loja, v_colega_u, 'professional'), (v_loja_b, v_dona_b, 'owner'), (v_loja_s, v_dona_s, 'owner');
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Beto', v_beto_u, true) RETURNING id INTO v_beto;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Colega', v_colega_u, true) RETURNING id INTO v_colega;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Cris', true) RETURNING id INTO v_cris;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Dani', true) RETURNING id INTO v_dani;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Eli', false) RETURNING id INTO v_eli;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja_b, 'Fabi', true) RETURNING id INTO v_fabi;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja_s, 'Gui', true) RETURNING id INTO v_gui;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja_s, 'Hugo', true) RETURNING id INTO v_hugo;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_corte;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Barba', 40, 30) RETURNING id INTO v_barba;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja_s, 'Corte', 80, 60) RETURNING id INTO v_corte_s;
  -- quem faz o Corte: Beto, Colega, Cris, Eli (inativo). Dani faz só Barba.
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  SELECT v_loja, p, v_corte FROM unnest(ARRAY[v_beto, v_colega, v_cris, v_eli]) AS p;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES (v_loja, v_dani, v_barba);
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente A', '11900000501') RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_s, 'Cliente S', '11900000502') RETURNING id INTO v_cli_s;
  v_amanha := date_trunc('day', now()) + interval '1 day 13 hours';
  -- atendimentos de teste (todos amanhã; um por horário; do Beto, salvo indicação)
  FOR x IN SELECT * FROM (VALUES
    ('T1', 0, 'corte'), ('T2', 2, 'corte'), ('T3', 4, 'corte'), ('T4', 6, 'corte'), ('T5', 8, 'corte'),
    ('T6', 10, 'corte'), ('T7', 12, 'corte')
  ) AS t(n, h, serv) LOOP
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES (v_loja, v_beto, v_corte, v_cli,
            v_amanha + x.h * interval '1 hour', v_amanha + x.h * interval '1 hour' + interval '1 hour', 'confirmed', 80)
    RETURNING id INTO v_id;
    INSERT INTO ids VALUES (x.n, v_id);
  END LOOP;
  -- a Cris já está ocupada às 15h (+2h do T... = horário de T4+0): conflito
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_cris, v_corte, v_cli, v_amanha + interval '6 hours', v_amanha + interval '7 hours', 'confirmed', 80)
  RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('CRIS_OCUPADA', v_id);
  -- loja S: um atendimento do Gui, que o Hugo "faria" se houvesse vínculo (não há nenhum)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja_s, v_gui, v_corte_s, v_cli_s, v_amanha, v_amanha + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_id;
  INSERT INTO ids VALUES ('S1', v_id);
  INSERT INTO ids VALUES ('dona', v_dona), ('recep', v_recep), ('beto_u', v_beto_u), ('colega_u', v_colega_u),
    ('dona_b', v_dona_b), ('dona_s', v_dona_s), ('beto', v_beto), ('cris', v_cris), ('dani', v_dani), ('eli', v_eli),
    ('fabi', v_fabi), ('hugo', v_hugo), ('colega', v_colega);
  SET LOCAL session_replication_role = origin;
END $$;

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.inicio(_n text) RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT starts_at FROM public.appointments WHERE id = (SELECT id FROM ids WHERE nome = _n) $f$;
CREATE FUNCTION pg_temp.quem(_n text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT p.name FROM public.appointments a JOIN public.professionals p ON p.id = a.professional_id
   WHERE a.id = (SELECT id FROM ids WHERE nome = _n) $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(text), pg_temp.inicio(text), pg_temp.quem(text) TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- ===== a dona e a recepção trocam; o destino atende o serviço
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mover_atendimento(pg_temp.id('T1'), pg_temp.id('cris'), pg_temp.inicio('T1'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND NOT (r ->> 'idempotente')::boolean, 'a dona deveria trocar T1 para a Cris, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.quem('T1') = 'Cris', 'T1 deveria ficar com a Cris');
  PERFORM pg_temp.como(pg_temp.id('recep'));
  r := public.brizu_mover_atendimento(pg_temp.id('T2'), pg_temp.id('colega'), pg_temp.inicio('T2'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.quem('T2') = 'Colega', 'a recepção deveria trocar T2 para o Colega, veio ' || r::text);
END $$;

-- ===== o destino NÃO atende o serviço, está inativo ou é de outra loja
DO $$
DECLARE r jsonb; c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('dani', 'PROFISSIONAL_NAO_ATENDE', 'a Dani (só faz Barba)'),
    ('eli', 'PROFISSIONAL_INVALIDO', 'a Eli, inativa'),
    ('fabi', 'PROFISSIONAL_INVALIDO', 'a Fabi, de outra loja')
  ) AS t(prof, codigo, descricao) LOOP
    PERFORM pg_temp.como(pg_temp.id('dona'));
    r := public.brizu_mover_atendimento(pg_temp.id('T3'), pg_temp.id(c.prof), pg_temp.inicio('T3'), true, true);
    RESET ROLE;
    PERFORM pg_temp.confere(r ->> 'code' = c.codigo, c.descricao || ' deveria dar ' || c.codigo || ', veio ' || r::text);
    PERFORM pg_temp.confere(pg_temp.quem('T3') = 'Beto', 'T3 não pode mudar de profissional por ' || c.descricao);
  END LOOP;
END $$;

-- ===== conflito de horário do destino, e idempotência com o mesmo profissional
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mover_atendimento(pg_temp.id('T4'), pg_temp.id('cris'), pg_temp.inicio('T4'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'HORARIO_OCUPADO', 'a Cris está ocupada neste horário, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.quem('T4') = 'Beto', 'T4 não muda no conflito');
  -- mesmo profissional e mesmo horário: idempotente, sem conferir vínculo
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mover_atendimento(pg_temp.id('T4'), pg_temp.id('beto'), pg_temp.inicio('T4'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'idempotente')::boolean, 'mesmo profissional e horário é idempotente, veio ' || r::text);
END $$;

-- ===== o profissional (dono ou colega) não troca; quem é de outra loja não vê
DO $$
DECLARE r jsonb; c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES ('beto_u', 'o profissional dono do atendimento'), ('colega_u', 'o colega'), ('dona_b', 'a dona de outra loja')) AS t(quem, descricao) LOOP
    PERFORM pg_temp.como(pg_temp.id(c.quem));
    r := public.brizu_mover_atendimento(pg_temp.id('T5'), pg_temp.id('cris'), pg_temp.inicio('T5'), true, true);
    RESET ROLE;
    PERFORM pg_temp.confere(r ->> 'code' = 'NAO_ENCONTRADO', c.descricao || ' não troca (NAO_ENCONTRADO), veio ' || r::text);
    PERFORM pg_temp.confere(pg_temp.quem('T5') = 'Beto', 'T5 não muda por ' || c.descricao);
  END LOOP;
END $$;

-- ===== trocar o profissional E o horário
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  r := public.brizu_mover_atendimento(pg_temp.id('T6'), pg_temp.id('cris'), pg_temp.inicio('T6') + interval '30 minutes', true, true);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND pg_temp.quem('T6') = 'Cris', 'troca de profissional e horário, veio ' || r::text);
END $$;

-- ===== loja SEM nenhum vínculo cadastrado: ninguém atende (a regra das reservas)
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona_s'));
  r := public.brizu_mover_atendimento(pg_temp.id('S1'), pg_temp.id('hugo'), pg_temp.inicio('S1'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere(r ->> 'code' = 'PROFISSIONAL_NAO_ATENDE', 'loja sem vínculos: o Hugo não atende, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.quem('S1') = 'Gui', 'S1 não muda');
END $$;

-- ===== o histórico diz de quem para quem
DO $$
DECLARE r record; n int;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.brizu_historico_do_atendimento(pg_temp.id('T1')) WHERE evento = 'horario';
  RESET ROLE;
  PERFORM pg_temp.confere(r.de_profissional = 'Beto' AND r.para_profissional = 'Cris' AND r.mudou_horario IS FALSE,
    'T1: histórico deveria dizer Beto -> Cris sem mudar o horário, veio ' || coalesce(row_to_json(r)::text, 'nada'));
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.brizu_historico_do_atendimento(pg_temp.id('T6')) WHERE evento = 'horario';
  RESET ROLE;
  PERFORM pg_temp.confere(r.de_profissional = 'Beto' AND r.para_profissional = 'Cris' AND r.mudou_horario IS TRUE,
    'T6: troca e horário, veio ' || coalesce(row_to_json(r)::text, 'nada'));
  -- o quem fez é o nome (a dona não tem profile aqui: "Equipe"), nunca o uuid
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT count(*) INTO n FROM public.brizu_historico_do_atendimento(pg_temp.id('T1')) h WHERE h.quem IS NOT NULL AND h.quem ~* '^[0-9a-f-]{36}$';
  RESET ROLE;
  PERFORM pg_temp.confere(n = 0, 'o histórico nunca devolve uuid no lugar do nome');
  -- movimento só de horário (mesmo profissional): sem nomes
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.brizu_mover_atendimento(pg_temp.id('T7'), pg_temp.id('beto'), pg_temp.inicio('T7') + interval '15 minutes', true, true);
  SELECT * INTO r FROM public.brizu_historico_do_atendimento(pg_temp.id('T7')) WHERE evento = 'horario';
  RESET ROLE;
  PERFORM pg_temp.confere(r.de_profissional IS NULL AND r.para_profissional IS NULL AND r.mudou_horario IS TRUE,
    'T7: só o horário mudou, sem nomes de profissional, veio ' || coalesce(row_to_json(r)::text, 'nada'));
END $$;

-- ===== o que o aviso à equipe lê (src/lib/infra/push-da-equipe.server.ts): cada mudança grava um evento com o
-- estado inteiro e uma versão maior, a linha da fila aponta para ele, e o histórico diz quem fez logo depois
DO $$
DECLARE r jsonb; e record; antes record; h record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recep'));
  r := public.brizu_mover_atendimento(pg_temp.id('T6'), pg_temp.id('colega'), pg_temp.inicio('T6'), true, true);
  RESET ROLE;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'segunda troca de T6, veio ' || r::text);
  RESET SESSION AUTHORIZATION;
  SELECT * INTO e FROM public.domain_events WHERE aggregate_id = pg_temp.id('T6') ORDER BY version DESC LIMIT 1;
  SELECT * INTO antes FROM public.domain_events WHERE aggregate_id = pg_temp.id('T6') AND version < e.version ORDER BY version DESC LIMIT 1;
  PERFORM pg_temp.confere(e.event_type = 'APPOINTMENT_UPDATED' AND e.payload ->> 'professional_id' = pg_temp.id('colega')::text,
    'o evento traz o profissional novo');
  PERFORM pg_temp.confere(antes.payload ->> 'professional_id' = pg_temp.id('cris')::text, 'o evento anterior traz quem perdeu o horário');
  PERFORM pg_temp.confere(e.payload ?& ARRAY['service_id', 'client_id', 'starts_at', 'ends_at', 'status'], 'o evento traz o estado inteiro');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.outbox_events o
    WHERE o.event_id = e.id AND o.channel = 'push' AND o.payload ->> 'appointment_id' = pg_temp.id('T6')::text) = 1,
    'um push na fila, ligado ao evento');
  SELECT * INTO h FROM public.appointment_status_history s
   WHERE s.appointment_id = pg_temp.id('T6') AND s.evento = 'horario' ORDER BY s.criado_em DESC LIMIT 1;
  PERFORM pg_temp.confere(h.feito_por = pg_temp.id('recep') AND h.criado_em >= e.created_at
    AND h.detalhes #>> '{para,professional_id}' = e.payload ->> 'professional_id'
    AND (h.detalhes #>> '{para,starts_at}')::timestamptz = (e.payload ->> 'starts_at')::timestamptz
    AND (h.detalhes #>> '{para,ends_at}')::timestamptz = (e.payload ->> 'ends_at')::timestamptz,
    'o histórico diz quem fez esta mudança, depois do evento');
END $$;

-- detalhes corrompido (id com 36 caracteres de hex e hífen fora do formato de uuid): o histórico segue sem erro e sem nomes
RESET SESSION AUTHORIZATION;
DO $$
DECLARE r record; v_loja uuid;
BEGIN
  SELECT shop_id INTO v_loja FROM public.appointments WHERE id = pg_temp.id('T7');
  INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, de, para, origem, detalhes)
  VALUES (pg_temp.id('T7'), v_loja, 'horario', 'confirmed', 'confirmed', 'painel',
          jsonb_build_object('de', jsonb_build_object('professional_id', repeat('-', 36)),
                             'para', jsonb_build_object('professional_id', repeat('a', 36))));
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE n int;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT count(*) INTO n FROM public.brizu_historico_do_atendimento(pg_temp.id('T7')) h
   WHERE h.de_profissional IS NOT NULL OR h.para_profissional IS NOT NULL;
  RESET ROLE;
  PERFORM pg_temp.confere(n = 0, 'id corrompido no detalhes não vira nome nem erro');
END $$;

RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.brizu_mover_atendimento(uuid, uuid, timestamptz, boolean, boolean)', 'EXECUTE'),
    'só authenticated executa brizu_mover_atendimento');
  RAISE NOTICE 'OK: trocar o profissional';
END $$;

ROLLBACK;
