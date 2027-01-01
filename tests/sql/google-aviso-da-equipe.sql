-- F26, etapa 3b (migração 20261124002320, decisão E1): a agenda do Google do
-- profissional avisa a equipe, que só marca por cima confirmando
-- (_confirmar_google); a Sofia nunca marca por cima. Só leitura (transação
-- desfeita no fim).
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
  -- daqui a 3 dias, 10h no relógio da loja: compromisso do Google do P1
  v_dia timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo')
                        + interval '3 days') AT TIME ZONE 'America/Sao_Paulo';
  v_h10 timestamptz := v_dia + interval '10 hours';
  v_r record;
  v_j jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dono, 'google-aviso-' || v_dono || '@teste.invalid');
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, trial_ends_at, bookings_enabled)
  VALUES (ARRAY['barbearia'], v_loja, v_dono, 'Google com aviso', 'google-aviso-' || v_loja, 'America/Sao_Paulo', now() + interval '20 days', true);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dono, 'owner');
  -- expediente o dia inteiro: o aviso do expediente (20261124002370) não entra
  -- no caminho deste teste, que é o do Google
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT v_loja, d, '00:00', '23:59', false FROM generate_series(0, 6) d;
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (v_p1, v_loja, 'P1', true), (v_p2, v_loja, 'P2', true);
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active)
  VALUES (v_serv, v_loja, 'Corte', 50, 30, true);
  -- os dois profissionais fazem o Corte: mover para outro profissional exige o vínculo (20261124003025)
  INSERT INTO public.professional_services (shop_id, professional_id, service_id)
  VALUES (v_loja, v_p1, v_serv), (v_loja, v_p2, v_serv);
  INSERT INTO public.clients (id, shop_id, name, phone) VALUES (v_cli, v_loja, 'C', '11955559201');
  INSERT INTO public.service_packages (id, shop_id, name, total_sessions, service_ids) VALUES (v_pac, v_loja, 'Pacote', 3, ARRAY[v_serv]);
  INSERT INTO public.client_packages (id, shop_id, client_id, package_id, total_sessions, sessions_used, expires_at)
  VALUES (v_cp, v_loja, v_cli, v_pac, 3, 0, now() + interval '30 days');
  -- o atendimento que se move (P2, às 15h)
  INSERT INTO public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_apt, v_loja, v_p2, v_serv, v_cli, v_dia + interval '15 hours', v_dia + interval '15 hours 30 minutes', 'confirmed', 50);
  -- o compromisso do Google do P1, das 10h às 11h
  INSERT INTO public.calendar_busy_blocks (professional_id, start_time, end_time)
  VALUES (v_p1, v_h10, v_h10 + interval '1 hour');
  SET LOCAL session_replication_role = origin;

  -- 1. painel (servidor): sem confirmar, avisa; confirmando, marca
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  BEGIN
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 50, NULL);
    IF v_r.ok OR v_r.error IS DISTINCT FROM 'conflito_google' THEN
      RAISE EXCEPTION 'painel sem confirmar devia avisar conflito_google (%, %)', v_r.ok, v_r.error;
    END IF;
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 50, NULL, true);
    IF NOT v_r.ok THEN
      RAISE EXCEPTION 'painel confirmando devia marcar por cima do Google (%)', v_r.error;
    END IF;
    -- fora do compromisso do Google, nada muda (11h, sem aviso)
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h10 + interval '1 hour', v_h10 + interval '90 minutes', 50, NULL);
    IF NOT v_r.ok THEN
      RAISE EXCEPTION 'painel fora do Google devia marcar sem aviso (%)', v_r.error;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 2. a recusa firme vem antes do aviso: horário ocupado E no Google é
  -- slot_taken, mesmo confirmando
  BEGIN
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
    VALUES (v_loja, v_p1, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 'confirmed', 50);
    SET LOCAL session_replication_role = origin;
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 50, NULL, true);
    IF v_r.ok OR v_r.error IS DISTINCT FROM 'slot_taken' THEN
      RAISE EXCEPTION 'ocupado e no Google devia recusar como slot_taken (%, %)', v_r.ok, v_r.error;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 3. pacote (sessão da dona): sem confirmar avisa e NÃO gasta a sessão;
  -- confirmando, marca e gasta uma
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dono, 'role', 'authenticated')::text, true);
  BEGIN
    v_j := public.brizu_agendar_com_pacote(v_loja, v_p1, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', v_cp);
    IF coalesce((v_j->>'ok')::boolean, false) OR v_j->>'code' IS DISTINCT FROM 'conflito_google' THEN
      RAISE EXCEPTION 'pacote sem confirmar devia avisar conflito_google: %', v_j;
    END IF;
    IF (SELECT sessions_used FROM public.client_packages WHERE id = v_cp) <> 0 THEN
      RAISE EXCEPTION 'pacote: o aviso do Google gastou uma sessão';
    END IF;
    v_j := public.brizu_agendar_com_pacote(v_loja, v_p1, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', v_cp, true);
    IF NOT coalesce((v_j->>'ok')::boolean, false) THEN
      RAISE EXCEPTION 'pacote confirmando devia marcar: %', v_j;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 4. arrastar (sessão da dona): mover o atendimento do P2 para o P1 às 10h
  BEGIN
    v_j := public.brizu_mover_atendimento(v_apt, v_p1, v_h10);
    IF coalesce((v_j->>'ok')::boolean, false) OR v_j->>'code' IS DISTINCT FROM 'CONFLITO_GOOGLE' THEN
      RAISE EXCEPTION 'mover sem confirmar devia avisar CONFLITO_GOOGLE: %', v_j;
    END IF;
    IF (SELECT professional_id FROM public.appointments WHERE id = v_apt) <> v_p2 THEN
      RAISE EXCEPTION 'mover: o aviso do Google moveu o atendimento';
    END IF;
    v_j := public.brizu_mover_atendimento(v_apt, v_p1, v_h10, true);
    IF NOT coalesce((v_j->>'ok')::boolean, false) THEN
      RAISE EXCEPTION 'mover confirmando devia mover: %', v_j;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 5. Sofia (remarcação, service_role): nunca marca por cima do Google
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT * INTO v_r FROM public.reschedule_appointment_safe(v_apt, v_p1, v_h10, v_h10 + interval '30 minutes');
  IF v_r.ok OR v_r.error IS DISTINCT FROM 'conflito_google' THEN
    RAISE EXCEPTION 'Sofia devia recusar conflito_google (%, %)', v_r.ok, v_r.error;
  END IF;

  -- 6. "qualquer profissional" do painel: o P1 está no Google, marca no P2;
  -- com os dois no Google, recusa com conflito_google (não confirma por cima)
  BEGIN
    SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(v_loja, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 50, NULL);
    IF NOT v_r.ok OR v_r.professional_id IS DISTINCT FROM v_p2 THEN
      RAISE EXCEPTION 'qualquer profissional devia marcar no P2 (%, %, %)', v_r.ok, v_r.professional_id, v_r.error;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;
  BEGIN
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.calendar_busy_blocks (professional_id, start_time, end_time)
    VALUES (v_p2, v_h10, v_h10 + interval '1 hour');
    SET LOCAL session_replication_role = origin;
    SELECT * INTO v_r FROM public.book_appointment_any_professional_admin(v_loja, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 50, NULL);
    IF v_r.ok OR v_r.error IS DISTINCT FROM 'conflito_google' THEN
      RAISE EXCEPTION 'qualquer profissional com os dois no Google devia recusar conflito_google (%, %)', v_r.ok, v_r.error;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 6b. o evento SINCRONIZADO do Google (brizu_aplicar_bloqueio_google grava em
  -- barber_schedule_blocks com reason 'gcal:...') também é aviso confirmável, não
  -- bloqueio firme; o bloqueio feito pela loja continua firme mesmo confirmando
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  BEGIN
    SET LOCAL session_replication_role = replica;
    DELETE FROM public.calendar_busy_blocks WHERE professional_id = v_p1;
    INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, reason)
    VALUES (v_loja, v_p1, v_h10, v_h10 + interval '1 hour', 'Evento do Google', 'gcal:evento-1');
    SET LOCAL session_replication_role = origin;
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 50, NULL);
    IF v_r.ok OR v_r.error IS DISTINCT FROM 'conflito_google' THEN
      RAISE EXCEPTION 'evento sincronizado sem confirmar devia avisar conflito_google (%, %)', v_r.ok, v_r.error;
    END IF;
    SELECT * INTO v_r FROM public.reschedule_appointment_safe(v_apt, v_p1, v_h10, v_h10 + interval '30 minutes');
    IF v_r.ok OR v_r.error IS DISTINCT FROM 'conflito_google' THEN
      RAISE EXCEPTION 'Sofia no evento sincronizado devia recusar conflito_google (%, %)', v_r.ok, v_r.error;
    END IF;
    SELECT * INTO v_r FROM public.book_appointment_admin_authorized(v_dono, v_loja, v_p1, v_serv, v_cli, v_h10, v_h10 + interval '30 minutes', 50, NULL, true);
    IF NOT v_r.ok THEN
      RAISE EXCEPTION 'evento sincronizado confirmando devia marcar (%)', v_r.error;
    END IF;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dono, 'role', 'authenticated')::text, true);
    v_j := public.brizu_mover_atendimento(v_apt, v_p1, v_h10 + interval '30 minutes');
    IF coalesce((v_j->>'ok')::boolean, false) OR v_j->>'code' IS DISTINCT FROM 'CONFLITO_GOOGLE' THEN
      RAISE EXCEPTION 'mover no evento sincronizado devia avisar CONFLITO_GOOGLE: %', v_j;
    END IF;
    -- bloqueio da loja (sem gcal:) no mesmo horário: firme, mesmo confirmando
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, reason)
    VALUES (v_loja, v_p1, v_h10 + interval '30 minutes', v_h10 + interval '1 hour', 'Folga', NULL);
    SET LOCAL session_replication_role = origin;
    v_j := public.brizu_mover_atendimento(v_apt, v_p1, v_h10 + interval '30 minutes', true);
    IF coalesce((v_j->>'ok')::boolean, false) OR v_j->>'code' IS DISTINCT FROM 'BLOQUEADO' THEN
      RAISE EXCEPTION 'bloqueio da loja devia recusar mesmo confirmando: %', v_j;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0T01';
  EXCEPTION WHEN SQLSTATE 'P0T01' THEN NULL;
  END;

  -- 7. EXECUTE de cada função recriada: o mesmo de antes (pelo nome: a
  -- assinatura muda de novo nas etapas seguintes, como a 20261124002370)
  IF EXISTS (
    SELECT 1 FROM pg_proc p
      CROSS JOIN (VALUES
        ('book_appointment_admin', 'authenticated', false),
        ('book_appointment_admin', 'service_role', false),
        ('brizu_mover_atendimento', 'anon', false),
        ('brizu_mover_atendimento', 'authenticated', true),
        ('brizu_agendar_com_pacote', 'authenticated', true),
        ('book_appointment_admin_authorized', 'authenticated', false),
        ('book_appointment_admin_authorized', 'service_role', true)) AS e(fn, papel, pode)
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = e.fn
       AND has_function_privilege(e.papel, p.oid, 'EXECUTE') IS DISTINCT FROM e.pode
  ) THEN
    RAISE EXCEPTION 'EXECUTE das funções recriadas diferente do de antes';
  END IF;
  -- e as assinaturas antigas não existem mais (nada de sobrecarga)
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('book_appointment_admin', 'book_appointment_admin_authorized',
                        'brizu_agendar_com_pacote', 'brizu_mover_atendimento')) <> 4 THEN
    RAISE EXCEPTION 'sobrou assinatura antiga de função da agenda';
  END IF;

  RAISE NOTICE 'Google com aviso da equipe OK';
END $$;

ROLLBACK;
