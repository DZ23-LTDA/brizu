-- F26, etapa 3a (migração 20261124002310): ordem das travas da agenda, reserva
-- de pagamento viva recusada à equipe e impasse (40P01) tratado.
-- Só leitura (transação desfeita no fim). A prova com conexões de verdade
-- (impasse antes, nenhum depois) está em tests/sql/agenda-caminhos-concorrencia.sh.
\set ON_ERROR_STOP 1
BEGIN;

DO $$
DECLARE
  v_ruins text;
BEGIN
  -- 1. em toda função de public que pega a trava do profissional e trava uma
  -- linha de appointments (SELECT ... FROM public.appointments ... FOR UPDATE,
  -- no mesmo comando), a trava do profissional vem ANTES: com a linha
  -- primeiro, duas funções mexendo no mesmo atendimento se esperam em cruz.
  -- (O FOR UPDATE de book_appointment_customer é em idempotency_keys, sob a
  -- trava da própria chave: não entra no ciclo da agenda.)
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname) INTO v_ruins
    FROM pg_proc p
   WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
     AND p.prosrc LIKE '%private.trava_profissional(%'
     AND p.prosrc ~* '\mfrom\s+public\.appointments\M[^;]*\mfor\s+update\M'
     -- o texto antes do PRIMEIRO desses comandos não contém a trava
     AND position('private.trava_profissional(' in
                  substring(p.prosrc from '(?is)^(.*?)\mfrom\s+public\.appointments\M[^;]*\mfor\s+update\M')) = 0;
  IF v_ruins IS NOT NULL THEN
    RAISE EXCEPTION 'linha travada antes da trava do profissional em: %', v_ruins;
  END IF;

  -- 2. as três que a 2310 mexe na ordem estão nessa regra (não saíram dela
  -- por terem perdido a trava ou o FOR UPDATE; a da Sofia relê a linha presa
  -- depois da trava)
  SELECT string_agg(f, ', ' ORDER BY f) INTO v_ruins
    FROM unnest(ARRAY['brizu_mover_atendimento', 'brizu_remarcar_nucleo',
                      'reschedule_appointment_safe']) f
   WHERE NOT EXISTS (SELECT 1 FROM pg_proc p
                      WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.proname = f
                        AND p.prosrc LIKE '%private.trava_profissional(%'
                        AND p.prosrc ~* '\mfor\s+update\M');
  IF v_ruins IS NOT NULL THEN
    RAISE EXCEPTION 'função sem a trava do profissional ou sem o FOR UPDATE: %', v_ruins;
  END IF;

  -- 3. a trava do profissional aparece UMA vez em cada (duas travas de
  -- profissional na mesma transação reabrem o impasse)
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname) INTO v_ruins
    FROM pg_proc p
   WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
     AND p.proname IN ('brizu_mover_atendimento', 'brizu_remarcar_nucleo',
                       'reschedule_appointment_safe', 'book_appointment_admin')
     AND (SELECT count(*) FROM regexp_matches(p.prosrc, 'private\.trava_profissional\(', 'g')) <> 1;
  IF v_ruins IS NOT NULL THEN
    RAISE EXCEPTION 'trava do profissional pega mais de uma vez em: %', v_ruins;
  END IF;

  -- 4. as que engoliam qualquer erro tratam o impasse antes do WHEN OTHERS
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname) INTO v_ruins
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('book_appointment_admin', 'reschedule_appointment_safe')
     AND NOT (position('WHEN deadlock_detected' in p.prosrc) BETWEEN 1 AND position('WHEN OTHERS' in p.prosrc));
  IF v_ruins IS NOT NULL THEN
    RAISE EXCEPTION 'impasse caindo em internal_error em: %', v_ruins;
  END IF;

  RAISE NOTICE 'ordem das travas da agenda OK';
END $$;

-- 5. comportamento: reserva de pagamento viva recusada à equipe
DO $$
DECLARE
  v_dono uuid := gen_random_uuid();
  v_loja uuid := gen_random_uuid();
  v_prof uuid := gen_random_uuid();
  v_serv uuid := gen_random_uuid();
  v_cli uuid := gen_random_uuid();
  v_apt uuid := gen_random_uuid();
  -- daqui a 3 dias, 10h no relógio da loja (dentro do expediente)
  v_ini timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo')
                        + interval '3 days 10 hours') AT TIME ZONE 'America/Sao_Paulo';
  v_cliu uuid := gen_random_uuid();
  v_clic uuid := gen_random_uuid();
  v_apt2 uuid := gen_random_uuid();
  v_ate timestamptz := now() + interval '10 minutes';
  v_ok boolean;
  v_err text;
  v_j jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dono, 'ordem-travas-' || v_dono || '@teste.invalid');
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, trial_ends_at, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dono, 'Ordem das travas', 'ordem-travas-' || v_loja, 'America/Sao_Paulo', now() + interval '20 days', true);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dono, 'owner');
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (v_prof, v_loja, 'P', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active)
  VALUES (v_serv, v_loja, 'Corte', 50, 30, true);
  INSERT INTO public.clients (id, shop_id, name, phone) VALUES (v_cli, v_loja, 'C', '11955559001');
  -- o atendimento que a equipe tenta mover para o horário segurado (um dia antes)
  INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_apt, v_loja, v_prof, v_serv, v_cli, v_ini - interval '1 day', v_ini - interval '1 day' + interval '30 minutes', 'confirmed', 50);
  -- a reserva viva do pagamento online, do MESMO cliente
  INSERT INTO public.appointment_holds (shop_id, professional_id, service_id, client_id, held_by, starts_at, ends_at, expires_at)
  VALUES (v_loja, v_prof, v_serv, v_cli, v_dono, v_ini, v_ini + interval '30 minutes', v_ate);
  -- cliente com conta: um atendimento dele (dois dias antes) e a reserva viva
  -- DELE no horário para onde tenta remarcar (outro agendamento que ele paga)
  INSERT INTO auth.users (id, email) VALUES (v_cliu, 'ordem-travas-cli-' || v_cliu || '@teste.invalid');
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES (v_clic, v_loja, 'CC', '11955559002', v_cliu);
  INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_apt2, v_loja, v_prof, v_serv, v_clic, v_ini - interval '2 days', v_ini - interval '2 days' + interval '30 minutes', 'confirmed', 50);
  INSERT INTO public.appointment_holds (shop_id, professional_id, service_id, client_id, held_by, starts_at, ends_at, expires_at)
  VALUES (v_loja, v_prof, v_serv, v_clic, v_cliu, v_ini + interval '1 hour', v_ini + interval '90 minutes', v_ate);
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT ok, error INTO v_ok, v_err FROM public.book_appointment_admin(v_loja, v_prof, v_serv, v_cli, v_ini, v_ini + interval '30 minutes', 50, NULL);
  IF v_ok OR v_err IS DISTINCT FROM 'horario_reservado_pagamento' THEN
    RAISE EXCEPTION 'book_appointment_admin marcou por cima da reserva viva (%, %)', v_ok, v_err;
  END IF;
  SELECT ok, error INTO v_ok, v_err FROM public.reschedule_appointment_safe(v_apt, v_prof, v_ini + interval '15 minutes', v_ini + interval '45 minutes');
  IF v_ok OR v_err IS DISTINCT FROM 'horario_reservado_pagamento' THEN
    RAISE EXCEPTION 'reschedule_appointment_safe remarcou por cima da reserva viva (%, %)', v_ok, v_err;
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dono, 'role', 'authenticated')::text, true);
  v_j := public.brizu_mover_atendimento(v_apt, v_prof, v_ini);
  IF (v_j->>'ok')::boolean OR v_j->>'code' IS DISTINCT FROM 'HORARIO_RESERVADO_PAGAMENTO'
     OR (v_j->>'ate')::timestamptz IS DISTINCT FROM v_ate THEN
    RAISE EXCEPTION 'brizu_mover_atendimento moveu por cima da reserva viva ou sem a validade: %', v_j;
  END IF;

  -- o cliente não remarca para cima da PRÓPRIA reserva viva (decisão do
  -- orquestrador, 2026-12-10): é de outro agendamento que ele está pagando
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cliu, 'role', 'authenticated')::text, true);
  SELECT ok, error INTO v_ok, v_err FROM public.reschedule_appointment_authorized(v_apt2, v_ini + interval '1 hour');
  IF v_ok OR v_err IS DISTINCT FROM 'horario_reservado_pagamento' THEN
    RAISE EXCEPTION 'reschedule_appointment_authorized remarcou por cima da própria reserva viva (%, %)', v_ok, v_err;
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dono, 'role', 'authenticated')::text, true);

  -- a remarcação da Sofia relê a linha presa depois da trava: atendimento
  -- cancelado não volta à agenda
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  -- (sem os gatilhos de status: só o estado da linha importa aqui)
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'canceled' WHERE id = v_apt;
  SET LOCAL session_replication_role = origin;
  SELECT ok, error INTO v_ok, v_err FROM public.reschedule_appointment_safe(v_apt, v_prof, v_ini + interval '2 hours', v_ini + interval '150 minutes');
  IF v_ok OR v_err IS DISTINCT FROM 'already_closed' THEN
    RAISE EXCEPTION 'reschedule_appointment_safe remarcou um atendimento cancelado (%, %)', v_ok, v_err;
  END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET status = 'confirmed' WHERE id = v_apt;
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dono, 'role', 'authenticated')::text, true);

  -- reserva vencida não segura nada: o mesmo movimento passa
  UPDATE public.appointment_holds SET expires_at = now() - interval '1 second' WHERE professional_id = v_prof;
  v_j := public.brizu_mover_atendimento(v_apt, v_prof, v_ini);
  IF NOT coalesce((v_j->>'ok')::boolean, false) THEN
    RAISE EXCEPTION 'brizu_mover_atendimento recusou com a reserva já vencida: %', v_j;
  END IF;

  RAISE NOTICE 'reserva de pagamento viva recusada à equipe OK';
END $$;

ROLLBACK;
