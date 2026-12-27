-- Área do cliente (migração 20261124002000): remarcar pelo app e ver a política
-- ao cancelar. Com o papel e o JWT de cada pessoa (como o navegador chama):
--   * cliente DONO remarca (mesma duração, histórico com origem 'cliente') e vê
--     a política;
--   * outro cliente da mesma loja, cliente de outra loja e a própria dona da
--     loja (a gerência usa brizu_mover_atendimento) recebem not_authorized na
--     remarcação; outro cliente e cliente de outra loja não veem a política;
--   * anon não executa nenhuma das duas; reschedule_appointment continua só
--     para service_role;
--   * cancelado não remarca; horário ocupado, bloqueado, no passado e dentro da
--     janela gratuita da política são recusados, sem mudar nada.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_u1 constant uuid := gen_random_uuid();   -- cliente dono
  v_u2 constant uuid := gen_random_uuid();   -- outro cliente da mesma loja
  v_u3 constant uuid := gen_random_uuid();   -- cliente de outra loja
  v_dona_b constant uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_prof uuid; v_prof_b uuid; v_serv uuid; v_serv_b uuid;
  v_c1 uuid; v_c2 uuid; v_c3 uuid;
  v_ap uuid; v_outro uuid; v_ap3 uuid;
  -- 08:00 locais daqui a 3 dias: a remarcação confere o expediente
  -- (20261124002030) e a prova não pode depender da hora em que roda
  v_ini constant timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo')
                                  + interval '3 days 8 hours') AT TIME ZONE 'America/Sao_Paulo';
  r record;
  v_n integer;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-remarca-dona-' || v_dona || '@teste.invalid'),
    (v_u1, 'prova-remarca-u1-' || v_u1 || '@teste.invalid'),
    (v_u2, 'prova-remarca-u2-' || v_u2 || '@teste.invalid'),
    (v_u3, 'prova-remarca-u3-' || v_u3 || '@teste.invalid'),
    (v_dona_b, 'prova-remarca-donab-' || v_dona_b || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova remarca A', 'prova-remarca-a-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova remarca B', 'prova-remarca-b-' || replace(v_dona_b::text, '-', ''))
  RETURNING id INTO v_loja_b;
  -- expediente de dia inteiro (00:00 a 00:00) nas duas lojas, fuso de São Paulo
  UPDATE public.shops SET timezone = 'America/Sao_Paulo' WHERE id IN (v_loja, v_loja_b);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT l, d, '00:00', '00:00', false FROM unnest(ARRAY[v_loja, v_loja_b]) AS l, generate_series(0, 6) AS d
  ON CONFLICT (shop_id, weekday) DO UPDATE SET opens_at = '00:00', closes_at = '00:00',
    break_start = NULL, break_end = NULL, closed = false;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_dona, true)
  RETURNING id INTO v_prof;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja_b, 'Bia', v_dona_b, true)
  RETURNING id INTO v_prof_b;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60)
  RETURNING id INTO v_serv;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja_b, 'Corte', 80, 60)
  RETURNING id INTO v_serv_b;
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Cliente 1', '11900000001', v_u1)
  RETURNING id INTO v_c1;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente 2', '11900000002', v_u2)
  RETURNING id INTO v_c2;
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja_b, 'Cliente 3', '11900000003', v_u3)
  RETURNING id INTO v_c3;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c1, v_ini, v_ini + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_ap;
  -- horário ocupado por outro cliente, 2 h depois
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c2, v_ini + interval '2 hours', v_ini + interval '3 hours', 'confirmed', 80)
  RETURNING id INTO v_outro;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja_b, v_prof_b, v_serv_b, v_c3, v_ini, v_ini + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_ap3;
  -- bloqueio da loja 5 h depois
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title)
  VALUES (v_loja, NULL, v_ini + interval '5 hours', v_ini + interval '6 hours', 'Prova');
  SET LOCAL session_replication_role = origin;

  -- ── permissões ───────────────────────────────────────────────────────────
  IF has_function_privilege('anon', 'public.reschedule_appointment_authorized(uuid,timestamptz)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.politica_de_cancelamento_do_agendamento(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.reschedule_appointment_authorized(uuid,timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.politica_de_cancelamento_do_agendamento(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.reschedule_appointment(uuid,timestamptz,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas: anon não executa, authenticated executa as duas, reschedule_appointment só o serviço';
  END IF;

  -- ── loja SEM política: o dono ainda vê uma linha (sem cobrança), então a
  -- tela pode liberar o cancelamento ─────────────────────────────────────────
  DELETE FROM public.barber_cancellation_policies WHERE shop_id = v_loja;
  PERFORM pg_temp.como(v_u1);
  IF (SELECT count(*) FROM public.politica_de_cancelamento_do_agendamento(v_ap) WHERE NOT cobra) <> 1 THEN
    RAISE EXCEPTION 'loja sem política: o cliente dono deveria ver uma linha sem cobrança';
  END IF;
  RESET ROLE;

  -- ── outros não remarcam nem veem. A função devolve uma linha a quem pode
  -- cancelar e nada a quem não pode; com a política da loja LIGADA a linha
  -- traz dado de cobrança, então um vazamento ficaria visível ────────────────
  INSERT INTO public.barber_cancellation_policies (shop_id, enabled, free_window_hours, partial_window_hours, partial_percent, no_show_percent)
  VALUES (v_loja, true, 1, 0, 50, 100)
  ON CONFLICT (shop_id) DO UPDATE SET enabled = true, free_window_hours = 1;
  PERFORM pg_temp.como(v_u1);
  IF (SELECT count(*) FROM public.politica_de_cancelamento_do_agendamento(v_ap)) <> 1 THEN
    RAISE EXCEPTION 'com a política ligada, o cliente dono deveria ver uma linha';
  END IF;
  RESET ROLE;
  FOR r IN SELECT * FROM (VALUES (v_u2, 'outro cliente'), (v_u3, 'cliente de outra loja'), (v_dona, 'dona da loja')) AS t(uid, quem) LOOP
    PERFORM pg_temp.como(r.uid);
    IF (SELECT error FROM public.reschedule_appointment_authorized(v_ap, v_ini + interval '1 day')) IS DISTINCT FROM 'not_authorized' THEN
      RAISE EXCEPTION '% não pode remarcar o agendamento do cliente', r.quem;
    END IF;
    IF r.quem <> 'dona da loja'
       AND (SELECT count(*) FROM public.politica_de_cancelamento_do_agendamento(v_ap)) <> 0 THEN
      RAISE EXCEPTION '% não pode ver a política do agendamento do cliente', r.quem;
    END IF;
    RESET ROLE;
  END LOOP;
  -- o cliente da outra loja também não mexe no agendamento da loja A pelo id
  PERFORM pg_temp.como(v_u1);
  IF (SELECT error FROM public.reschedule_appointment_authorized(v_ap3, v_ini + interval '1 day')) IS DISTINCT FROM 'not_authorized' THEN
    RAISE EXCEPTION 'o cliente da loja A não pode remarcar agendamento da loja B';
  END IF;
  RESET ROLE;
  IF (SELECT starts_at FROM public.appointments WHERE id = v_ap) <> v_ini
     OR (SELECT starts_at FROM public.appointments WHERE id = v_ap3) <> v_ini THEN
    RAISE EXCEPTION 'recusa não pode mudar nada';
  END IF;

  -- ── o dono: ocupado, bloqueado e passado recusados ───────────────────────
  PERFORM pg_temp.como(v_u1);
  IF (SELECT error FROM public.reschedule_appointment_authorized(v_ap, v_ini + interval '2 hours 30 minutes')) IS DISTINCT FROM 'slot_taken'
     OR (SELECT error FROM public.reschedule_appointment_authorized(v_ap, v_ini + interval '5 hours')) IS DISTINCT FROM 'blocked'
     OR (SELECT error FROM public.reschedule_appointment_authorized(v_ap, now() - interval '2 hours')) IS DISTINCT FROM 'invalid_date'
     OR (SELECT error FROM public.reschedule_appointment_authorized(v_ap, now() - interval '30 seconds')) IS DISTINCT FROM 'invalid_date'
     OR (SELECT error FROM public.reschedule_appointment_authorized(v_ap, now())) IS DISTINCT FROM 'invalid_date'
     OR (SELECT error FROM public.reschedule_appointment_authorized(v_ap, 'infinity'::timestamptz)) IS DISTINCT FROM 'invalid_date'
     OR (SELECT error FROM public.reschedule_appointment_authorized(v_ap, '-infinity'::timestamptz)) IS DISTINCT FROM 'invalid_date' THEN
    RAISE EXCEPTION 'horário ocupado, bloqueado, no passado (mesmo há segundos ou agora) ou infinito deveria ser recusado';
  END IF;
  RESET ROLE;
  IF (SELECT starts_at FROM public.appointments WHERE id = v_ap) <> v_ini
     OR EXISTS (SELECT 1 FROM public.appointment_status_history WHERE appointment_id = v_ap AND evento = 'horario') THEN
    RAISE EXCEPTION 'as recusas não podem mudar o horário nem gravar histórico';
  END IF;
  PERFORM pg_temp.como(v_u1);
  -- ── reserva em andamento (hold) segura o horário, de OUTRA pessoa ou do
  -- próprio cliente (a dele é de outro agendamento que ele está pagando;
  -- 20261124002310): recusa com horario_reservado_pagamento ───────────────────
  RESET ROLE;
  INSERT INTO public.appointment_holds (shop_id, professional_id, service_id, client_id, held_by, starts_at, ends_at, expires_at)
  VALUES (v_loja, v_prof, v_serv, v_c2, v_u2, v_ini + interval '7 hours', v_ini + interval '8 hours', now() + interval '10 minutes'),
         (v_loja, v_prof, v_serv, v_c1, v_u1, v_ini + interval '9 hours', v_ini + interval '10 hours', now() + interval '10 minutes');
  PERFORM pg_temp.como(v_u1);
  IF (SELECT error FROM public.reschedule_appointment_authorized(v_ap, v_ini + interval '7 hours')) IS DISTINCT FROM 'horario_reservado_pagamento' THEN
    RAISE EXCEPTION 'horário segurado pela reserva de outra pessoa não pode ser tomado';
  END IF;
  RESET ROLE;
  IF (SELECT starts_at FROM public.appointments WHERE id = v_ap) <> v_ini THEN
    RAISE EXCEPTION 'a recusa pelo hold não pode mudar nada';
  END IF;
  PERFORM pg_temp.como(v_u1);
  -- ── o dono vê a política e remarca (mesma duração, histórico) ────────────
  IF NOT EXISTS (SELECT 1 FROM public.politica_de_cancelamento_do_agendamento(v_ap)) THEN
    RAISE EXCEPTION 'o cliente dono deveria ver a política';
  END IF;
  SELECT * INTO r FROM public.reschedule_appointment_authorized(v_ap, v_ini + interval '1 day');
  RESET ROLE;
  IF NOT r.ok THEN
    RAISE EXCEPTION 'o cliente dono deveria remarcar: %', r.error;
  END IF;
  -- o próprio hold do cliente também segura o horário (é de outro agendamento
  -- que ele está pagando: remarcar por cima daria dois atendimentos)
  PERFORM pg_temp.como(v_u1);
  SELECT * INTO r FROM public.reschedule_appointment_authorized(v_ap, v_ini + interval '9 hours');
  IF r.ok OR r.error IS DISTINCT FROM 'horario_reservado_pagamento' THEN
    RAISE EXCEPTION 'o hold do próprio cliente deveria recusar a remarcação (%, %)', r.ok, r.error;
  END IF;
  SELECT * INTO r FROM public.reschedule_appointment_authorized(v_ap, v_ini + interval '1 day');
  RESET ROLE;
  -- o cliente ligado só por auth_user_id também é o dono do agendamento dele
  PERFORM pg_temp.como(v_u2);
  SELECT * INTO r FROM public.reschedule_appointment_authorized(v_outro, v_ini + interval '1 day 3 hours');
  RESET ROLE;
  IF NOT r.ok THEN
    RAISE EXCEPTION 'cliente ligado por auth_user_id deveria remarcar o próprio agendamento: %', r.error;
  END IF;
  IF (SELECT starts_at::text || '|' || ends_at::text FROM public.appointments WHERE id = v_ap)
     <> (v_ini + interval '1 day')::text || '|' || (v_ini + interval '1 day 1 hour')::text THEN
    RAISE EXCEPTION 'a remarcação deveria manter a duração do agendamento';
  END IF;
  SELECT count(*) INTO v_n FROM public.appointment_status_history
   WHERE appointment_id = v_ap AND evento = 'horario' AND origem = 'cliente' AND feito_por = v_u1
     AND (detalhes->'de'->>'starts_at')::timestamptz = v_ini;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'a remarcação deveria gravar o histórico (%)', v_n;
  END IF;

  -- ── prazo da política: dentro da janela gratuita não remarca ─────────────
  INSERT INTO public.barber_cancellation_policies (shop_id, enabled, free_window_hours, partial_window_hours, partial_percent, no_show_percent)
  VALUES (v_loja, true, 200, 0, 50, 100)
  ON CONFLICT (shop_id) DO UPDATE SET enabled = true, free_window_hours = 200;
  PERFORM pg_temp.como(v_u1);
  IF (SELECT error FROM public.reschedule_appointment_authorized(v_ap, v_ini + interval '2 days')) IS DISTINCT FROM 'reschedule_window_closed' THEN
    RAISE EXCEPTION 'dentro da janela gratuita da política não pode remarcar';
  END IF;
  IF NOT (SELECT cobra FROM public.politica_de_cancelamento_do_agendamento(v_ap)) THEN
    RAISE EXCEPTION 'dentro da janela, a política vista pelo cliente deveria cobrar';
  END IF;
  RESET ROLE;
  UPDATE public.barber_cancellation_policies SET enabled = false WHERE shop_id = v_loja;

  -- ── duração gravada zero (dado torto): não remarca, nada muda ────────────
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET ends_at = starts_at WHERE id = v_ap;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_u1);
  IF (SELECT error FROM public.reschedule_appointment_authorized(v_ap, v_ini + interval '2 days')) IS DISTINCT FROM 'invalid_time' THEN
    RAISE EXCEPTION 'agendamento com duração zero não pode ser remarcado';
  END IF;
  RESET ROLE;
  IF (SELECT starts_at FROM public.appointments WHERE id = v_ap) <> v_ini + interval '1 day' THEN
    RAISE EXCEPTION 'a recusa por duração não pode mudar o horário';
  END IF;
  UPDATE public.appointments SET ends_at = starts_at + interval '1 hour' WHERE id = v_ap;

  -- ── agendamento que já passou não é movido para o futuro ─────────────────
  SET LOCAL session_replication_role = replica;
  UPDATE public.appointments SET starts_at = now() - interval '1 day', ends_at = now() - interval '23 hours'
   WHERE id = v_ap3;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_u3);
  IF (SELECT error FROM public.reschedule_appointment_authorized(v_ap3, v_ini + interval '2 days')) IS DISTINCT FROM 'already_closed' THEN
    RAISE EXCEPTION 'agendamento que já passou não pode ser remarcado';
  END IF;
  RESET ROLE;

  -- ── cancelado não remarca ────────────────────────────────────────────────
  UPDATE public.appointments SET status = 'canceled' WHERE id = v_ap;
  PERFORM pg_temp.como(v_u1);
  IF (SELECT error FROM public.reschedule_appointment_authorized(v_ap, v_ini + interval '2 days')) IS DISTINCT FROM 'already_closed' THEN
    RAISE EXCEPTION 'agendamento cancelado não pode ser remarcado';
  END IF;
  RESET ROLE;

  -- ── loja somente leitura (plano): nem o cliente grava ────────────────────
  -- (o plano do cliente vem de private.brizu_loja_aceita_escrita desde a
  -- 20261124002570; aqui a função é trocada SÓ nesta transação, desfeita no fim,
  -- para a loja A ler como somente leitura; fica por último para não encobrir os
  -- outros casos. O caminho real, com a loja sem plano e a sessão da API, está
  -- em tests/sql/cliente-remarca-loja-ativa.sql)
  UPDATE public.appointments SET status = 'confirmed' WHERE id = v_ap;
  EXECUTE format($q$CREATE OR REPLACE FUNCTION private.brizu_loja_aceita_escrita(_shop_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog'
    AS $b$ SELECT _shop_id IS DISTINCT FROM %L::uuid $b$ $q$, v_loja);
  PERFORM pg_temp.como(v_u1);
  IF (SELECT error FROM public.reschedule_appointment_authorized(v_ap, v_ini + interval '2 days')) IS DISTINCT FROM 'shop_read_only' THEN
    RAISE EXCEPTION 'loja somente leitura não pode aceitar remarcação';
  END IF;
  RESET ROLE;
  IF (SELECT starts_at FROM public.appointments WHERE id = v_ap) <> v_ini + interval '1 day' THEN
    RAISE EXCEPTION 'a recusa por somente leitura não pode mudar o horário';
  END IF;
END;
$$;

-- anon não executa (a chamada falha por permissão)
SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM * FROM public.reschedule_appointment_authorized(gen_random_uuid(), now() + interval '1 day');
    RAISE EXCEPTION 'anon não pode executar a remarcação';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM * FROM public.politica_de_cancelamento_do_agendamento(gen_random_uuid());
    RAISE EXCEPTION 'anon não pode executar a política';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
RESET ROLE;

ROLLBACK;
