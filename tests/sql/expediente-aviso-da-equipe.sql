-- F26, etapa 4 (migração 20261124002370, decisão E2): fora do expediente, a
-- equipe marca só confirmando (_confirmar_expediente); a Sofia nunca. Só leitura
-- (transação desfeita no fim).
\set ON_ERROR_STOP 1
BEGIN;

DO $$
DECLARE
  v_dono uuid := gen_random_uuid();
  v_loja uuid := gen_random_uuid();
  v_p1 uuid := gen_random_uuid();
  v_p2 uuid := gen_random_uuid();
  v_serv uuid := gen_random_uuid();
  v_cli uuid := gen_random_uuid();
  v_pac uuid := gen_random_uuid();
  v_cp uuid := gen_random_uuid();
  v_apt uuid := gen_random_uuid();
  -- daqui a 3 dias, no relógio da loja; expediente 9h às 18h, almoço 12h às 13h
  v_dia timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo')
                        + interval '3 days') AT TIME ZONE 'America/Sao_Paulo';
  v_h10 timestamptz := v_dia + interval '10 hours';
  v_h1230 timestamptz := v_dia + interval '12 hours 30 minutes';
  v_h20 timestamptz := v_dia + interval '20 hours';
  v_r record;
  v_j jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dono, 'expediente-aviso-' || v_dono || '@teste.invalid');
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, trial_ends_at, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dono, 'Expediente com aviso', 'expediente-aviso-' || v_loja, 'America/Sao_Paulo', now() + interval '20 days', true);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dono, 'owner');
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, break_start, break_end, closed)
  SELECT v_loja, d, '09:00', '18:00', '12:00', '13:00', false FROM generate_series(0, 6) d;
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (v_p1, v_loja, 'P1', true), (v_p2, v_loja, 'P2', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active)
  VALUES (v_serv, v_loja, 'Corte', 50, 30, true);
  INSERT INTO public.clients (id, shop_id, name, phone) VALUES (v_cli, v_loja, 'C', '11955559301');
  INSERT INTO public.service_packages (id, shop_id, name, total_sessions, service_ids) VALUES (v_pac, v_loja, 'Pacote', 3, ARRAY[v_serv]);
  INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, expires_at)
  VALUES (v_cp, v_loja, v_cli, v_pac, 3, 0, now() + interval '30 days');
  -- o atendimento que se move (P2, às 15h, dentro do expediente)
  INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_apt, v_loja, v_p2, v_serv, v_cli, v_dia + interval '15 hours', v_dia + interval '15 hours 30 minutes', 'confirmed', 50);
  SET LOCAL session_replication_role = origin;

  -- 0. a regra: dentro, no almoço e depois do fechamento
  IF NOT private.brizu_no_expediente(v_loja, v_h10, v_h10 + interval '30 minutes')
     OR private.brizu_no_expediente(v_loja, v_h1230, v_h1230 + interval '30 minutes')
     OR private.brizu_no_expediente(v_loja, v_h20, v_h20 + interval '30 minutes')
     OR private.brizu_no_expediente(v_loja, v_dia + interval '17 hours 45 minutes', v_dia + interval '18 hours 15 minutes') THEN
    RAISE EXCEPTION 'private.brizu_no_expediente fora da regra do expediente';
  END IF;

  -- 1. painel (servidor): dentro marca sem aviso; fora avisa; confirmando marca
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  BEGIN
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 50, NULL);
    IF NOT v_r.ok THEN
      RAISE EXCEPTION 'painel dentro do expediente devia marcar sem aviso (%)', v_r.error;
    END IF;
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h20, v_h20 + interval '30 minutes', 50, NULL);
    IF v_r.ok OR v_r.error IS DISTINCT FROM 'fora_do_expediente' THEN
      RAISE EXCEPTION 'painel fora do expediente sem confirmar devia avisar (%, %)', v_r.ok, v_r.error;
    END IF;
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h1230, v_h1230 + interval '30 minutes', 50, NULL);
    IF v_r.ok OR v_r.error IS DISTINCT FROM 'fora_do_expediente' THEN
      RAISE EXCEPTION 'painel no almoço sem confirmar devia avisar (%, %)', v_r.ok, v_r.error;
    END IF;
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h20, v_h20 + interval '30 minutes', 50, NULL, false, true);
    IF NOT v_r.ok THEN
      RAISE EXCEPTION 'painel fora do expediente confirmando devia marcar (%)', v_r.error;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 2. a ordem: recusa firme antes do expediente; expediente antes do Google
  BEGIN
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.calendar_busy_blocks (professional_id, start_time, end_time)
    VALUES (v_p1, v_h20, v_h20 + interval '1 hour');
    SET LOCAL session_replication_role = origin;
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h20, v_h20 + interval '30 minutes', 50, NULL);
    IF v_r.error IS DISTINCT FROM 'fora_do_expediente' THEN
      RAISE EXCEPTION 'fora do expediente e no Google: o primeiro aviso devia ser o do expediente (%)', v_r.error;
    END IF;
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h20, v_h20 + interval '30 minutes', 50, NULL, false, true);
    IF v_r.error IS DISTINCT FROM 'conflito_google' THEN
      RAISE EXCEPTION 'confirmado o expediente, o próximo aviso devia ser o do Google (%)', v_r.error;
    END IF;
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h20, v_h20 + interval '30 minutes', 50, NULL, true, true);
    IF NOT v_r.ok THEN
      RAISE EXCEPTION 'confirmados os dois avisos, devia marcar (%)', v_r.error;
    END IF;
    -- ocupado agora: firme, mesmo confirmando os dois
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h20, v_h20 + interval '30 minutes', 50, NULL, true, true);
    IF v_r.error IS DISTINCT FROM 'slot_taken' THEN
      RAISE EXCEPTION 'ocupado devia recusar como slot_taken mesmo confirmando (%)', v_r.error;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 3. pacote (sessão da dona): fora avisa sem gastar sessão; confirmando marca
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dono, 'role', 'authenticated')::text, true);
  BEGIN
    v_j := public.brizu_agendar_com_pacote(v_loja, v_p1, v_serv, v_cli, v_h20, v_h20 + interval '30 minutes', v_cp);
    IF coalesce((v_j->>'ok')::boolean, false) OR v_j->>'code' IS DISTINCT FROM 'fora_do_expediente' THEN
      RAISE EXCEPTION 'pacote fora do expediente sem confirmar devia avisar: %', v_j;
    END IF;
    IF (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 0 THEN
      RAISE EXCEPTION 'pacote: o aviso do expediente gastou uma sessão';
    END IF;
    v_j := public.brizu_agendar_com_pacote(v_loja, v_p1, v_serv, v_cli, v_h20, v_h20 + interval '30 minutes', v_cp, false, true);
    IF NOT coalesce((v_j->>'ok')::boolean, false) THEN
      RAISE EXCEPTION 'pacote fora do expediente confirmando devia marcar: %', v_j;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 4. arrastar (sessão da dona): mover para as 20h
  BEGIN
    v_j := public.brizu_mover_atendimento(v_apt, v_p2, v_h20);
    IF coalesce((v_j->>'ok')::boolean, false) OR v_j->>'code' IS DISTINCT FROM 'FORA_DO_EXPEDIENTE' THEN
      RAISE EXCEPTION 'mover fora do expediente sem confirmar devia avisar: %', v_j;
    END IF;
    v_j := public.brizu_mover_atendimento(v_apt, v_p2, v_h20, false, true);
    IF NOT coalesce((v_j->>'ok')::boolean, false) THEN
      RAISE EXCEPTION 'mover fora do expediente confirmando devia mover: %', v_j;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 5. Sofia (remarcação, service_role) e "qualquer profissional": nunca fora
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT * INTO v_r FROM public.reschedule_appointment_safe(v_apt, v_p2, v_h20, v_h20 + interval '30 minutes');
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'fora_do_expediente' THEN
    RAISE EXCEPTION 'Sofia devia recusar fora_do_expediente (%, %)', v_r.ok, v_r.error;
  END IF;
  SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(v_loja, v_serv, v_cli, v_h20, v_h20 + interval '30 minutes', 50, NULL);
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'fora_do_expediente' THEN
    RAISE EXCEPTION '"qualquer profissional" devia recusar fora_do_expediente (%, %)', v_r.ok, v_r.error;
  END IF;

  -- 6. EXECUTE de cada função recriada (o de antes) e da regra (só o dono)
  IF has_function_privilege('authenticated', 'public.book_appointment_admin(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,boolean,boolean)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.book_appointment_admin(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,boolean,boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz,boolean)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz,boolean)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean,boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.book_appointment_admin_authorized(uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,boolean,boolean)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.book_appointment_admin_authorized(uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,boolean,boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_no_expediente(uuid,timestamptz,timestamptz)', 'EXECUTE')
     OR has_function_privilege('service_role', 'private.brizu_no_expediente(uuid,timestamptz,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'EXECUTE das funções diferente do esperado';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('book_appointment_admin', 'book_appointment_admin_authorized',
                        'brizu_agendar_com_pacote', 'brizu_mover_atendimento')) <> 4 THEN
    RAISE EXCEPTION 'sobrou assinatura antiga de função da agenda';
  END IF;

  RAISE NOTICE 'expediente com aviso da equipe OK';
END $$;

ROLLBACK;
