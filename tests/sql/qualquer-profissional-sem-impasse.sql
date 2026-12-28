-- F26, etapa 3a-bis (migração 20261124002315): "qualquer profissional" sem
-- impasse. Cada candidato recusado solta a trava do profissional; o sorteio
-- continua sem vício. Só leitura (transação desfeita no fim). A prova com
-- conexões de verdade está em tests/sql/agenda-caminhos-concorrencia.sh
-- (corrida qualquer-profissional).
\set ON_ERROR_STOP 1
BEGIN;

DO $$
DECLARE
  v_dono uuid := gen_random_uuid();
  v_cliu uuid := gen_random_uuid();
  v_loja uuid := gen_random_uuid();
  v_p1 uuid := gen_random_uuid();
  v_p2 uuid := gen_random_uuid();
  v_serv uuid := gen_random_uuid();
  v_cli uuid := gen_random_uuid();
  v_clic uuid := gen_random_uuid();
  -- daqui a 3 dias, 10h e 11h no relógio da loja
  v_dia timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo')
                        + interval '3 days') AT TIME ZONE 'America/Sao_Paulo';
  v_h10 timestamptz := v_dia + interval '10 hours';
  v_h11 timestamptz := v_dia + interval '11 hours';
  v_h12 timestamptz := v_dia + interval '12 hours';
  v_r record;
  v_travas int;
  v_n1 int := 0;
  v_n2 int := 0;
  v_pick uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dono, 'qualquer-prof-' || v_dono || '@teste.invalid'),
    (v_cliu, 'qualquer-prof-cli-' || v_cliu || '@teste.invalid');
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, trial_ends_at, bookings_enabled, marketplace_visible, plan_status)
  VALUES (ARRAY['barbearia'], v_loja, v_dono, 'Qualquer profissional', 'qualquer-prof-' || v_loja, 'America/Sao_Paulo',
          now() + interval '20 days', true, true, 'active');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dono, 'owner');
  -- expediente o dia inteiro: o aviso do expediente (20261124002370) não entra
  -- no caminho deste teste
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (v_p1, v_loja, 'P1', true), (v_p2, v_loja, 'P2', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active)
  VALUES (v_serv, v_loja, 'Corte', 50, 30, true);
  INSERT INTO public.clients (id, shop_id, name, phone) VALUES (v_cli, v_loja, 'C', '11955559101');
  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES (v_clic, v_loja, 'CC', '11955559102', v_cliu);
  -- 10h: os dois ocupados. 11h: só o P1 ocupado. 12h: P1 com reserva viva.
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price) VALUES
    (v_loja, v_p1, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 'confirmed', 50),
    (v_loja, v_p2, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 'confirmed', 50),
    (v_loja, v_p1, v_serv, v_cli, v_h11, v_h11 + interval '30 minutes', 'confirmed', 50);
  INSERT INTO public.appointment_holds (shop_id, professional_id, service_id, client_id, held_by, starts_at, ends_at, expires_at)
  -- (reservas de OUTRO cliente, v_clic, salvo a das 15h)
  VALUES (v_loja, v_p1, v_serv, v_clic, v_cliu, v_h12, v_h12 + interval '30 minutes', now() + interval '10 minutes'),
  -- 13h: P1 com reserva viva e P2 ocupado
         (v_loja, v_p1, v_serv, v_clic, v_cliu, v_h12 + interval '1 hour', v_h12 + interval '90 minutes', now() + interval '10 minutes'),
  -- 15h: reserva viva do MESMO cliente (v_cli) no P1, P2 livre
         (v_loja, v_p1, v_serv, v_cli, v_dono, v_h12 + interval '3 hours', v_h12 + interval '210 minutes', now() + interval '10 minutes');
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_p2, v_serv, v_cli, v_h12 + interval '1 hour', v_h12 + interval '90 minutes', 'confirmed', 50);
  SET LOCAL session_replication_role = origin;

  -- 1. painel, os dois ocupados: recusa e NENHUMA trava de profissional fica
  -- presa (antes: as duas, até o fim da transação)
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  BEGIN
    SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(v_loja, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 50, NULL);
    SELECT count(*) INTO v_travas FROM pg_locks WHERE locktype = 'advisory' AND mode = 'ExclusiveLock' AND pid = pg_backend_pid();
    IF v_r.ok OR v_r.error IS DISTINCT FROM 'slot_taken' THEN
      RAISE EXCEPTION 'painel, os dois ocupados: devia recusar com slot_taken (%, %)', v_r.ok, v_r.error;
    END IF;
    IF v_travas <> 0 THEN
      RAISE EXCEPTION 'painel, os dois ocupados: % trava(s) de profissional presa(s) depois da recusa', v_travas;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 2. painel, só o P1 ocupado: marca no P2 e fica UMA trava (a do P2)
  BEGIN
    SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(v_loja, v_serv, v_cli, v_h11, v_h11 + interval '30 minutes', 50, NULL);
    SELECT count(*) INTO v_travas FROM pg_locks WHERE locktype = 'advisory' AND mode = 'ExclusiveLock' AND pid = pg_backend_pid();
    IF NOT v_r.ok OR v_r.professional_id IS DISTINCT FROM v_p2 THEN
      RAISE EXCEPTION 'painel, só o P1 ocupado: devia marcar no P2 (%, %, %)', v_r.ok, v_r.professional_id, v_r.error;
    END IF;
    IF v_travas <> 1 THEN
      RAISE EXCEPTION 'painel, só o P1 ocupado: % travas (devia ficar só a do P2)', v_travas;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 3. painel, reserva de pagamento viva no P1: tenta o P2 (não para no P1)
  BEGIN
    SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(v_loja, v_serv, v_cli, v_h12, v_h12 + interval '30 minutes', 50, NULL);
    IF NOT v_r.ok OR v_r.professional_id IS DISTINCT FROM v_p2 THEN
      RAISE EXCEPTION 'painel, reserva viva no P1: devia marcar no P2 (%, %, %)', v_r.ok, v_r.professional_id, v_r.error;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 3b. painel, P1 com reserva viva e P2 ocupado: a recusa diz que há
  -- pagamento em andamento (não só "ocupado")
  SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(v_loja, v_serv, v_cli, v_h12 + interval '1 hour', v_h12 + interval '90 minutes', 50, NULL);
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'horario_reservado_pagamento' THEN
    RAISE EXCEPTION 'painel, reserva viva no P1 e P2 ocupado: devia recusar com horario_reservado_pagamento (%, %)', v_r.ok, v_r.error;
  END IF;

  -- 3c. painel, reserva viva do MESMO cliente no P1 e P2 livre: não marca
  -- o P2 por cima (o cliente ficaria com dois atendimentos no mesmo horário)
  SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(v_loja, v_serv, v_cli, v_h12 + interval '3 hours', v_h12 + interval '210 minutes', 50, NULL);
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'horario_reservado_pagamento' THEN
    RAISE EXCEPTION 'painel, reserva viva do mesmo cliente: devia recusar com horario_reservado_pagamento (%, %, %)', v_r.ok, v_r.professional_id, v_r.error;
  END IF;

  -- 4. público (cliente com conta), os dois ocupados: recusa sem trava presa
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'service_role', 'sub', v_cliu)::text, true);
  BEGIN
    SELECT * INTO v_r FROM public.book_appointment_any_professional(v_loja, v_serv, v_clic, v_h10, v_h10 + interval '30 minutes', 50, NULL);
    SELECT count(*) INTO v_travas FROM pg_locks WHERE locktype = 'advisory' AND mode = 'ExclusiveLock' AND pid = pg_backend_pid();
    IF v_r.ok OR v_r.error IS DISTINCT FROM 'no_professional_available' THEN
      RAISE EXCEPTION 'público, os dois ocupados: devia recusar (%, %)', v_r.ok, v_r.error;
    END IF;
    IF v_travas <> 0 THEN
      RAISE EXCEPTION 'público, os dois ocupados: % trava(s) de profissional presa(s) depois da recusa', v_travas;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 4b. público, o MESMO cliente (v_clic) com reserva viva às 12h no P1 e o
  -- P2 livre: não marca o P2 por cima
  SELECT * INTO v_r FROM public.book_appointment_any_professional(v_loja, v_serv, v_clic, v_h12, v_h12 + interval '30 minutes', 50, NULL);
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'horario_reservado_pagamento' THEN
    RAISE EXCEPTION 'público, reserva viva do mesmo cliente: devia recusar com horario_reservado_pagamento (%, %, %)', v_r.ok, v_r.professional_id, v_r.error;
  END IF;

  -- 5. o sorteio continua sem vício: 200 marcações (cada uma desfeita) num
  -- horário com os dois livres (o mesmo dia, 14h); cada um tem
  -- de sair entre 60 e 140 vezes (binomial 200 x 0,5: fora disso é vício)
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  FOR i IN 1..200 LOOP
    BEGIN
      SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(v_loja, v_serv, v_cli, v_dia + interval '14 hours', v_dia + interval '14 hours 30 minutes', 50, NULL);
      v_pick := v_r.professional_id;
      RAISE EXCEPTION USING ERRCODE = 'P0T01';
    EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
    END;
    IF v_pick = v_p1 THEN v_n1 := v_n1 + 1; ELSIF v_pick = v_p2 THEN v_n2 := v_n2 + 1; END IF;
  END LOOP;
  IF v_n1 + v_n2 <> 200 OR v_n1 NOT BETWEEN 60 AND 140 THEN
    RAISE EXCEPTION 'sorteio viciado ou falho: P1 %, P2 % (de 200)', v_n1, v_n2;
  END IF;

  RAISE NOTICE 'qualquer profissional sem impasse OK (sorteio: P1 %, P2 %)', v_n1, v_n2;
END $$;

ROLLBACK;
