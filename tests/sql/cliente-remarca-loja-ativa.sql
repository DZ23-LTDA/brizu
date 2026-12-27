-- O cliente remarca pelo app numa loja ATIVA (migração 20261124002570).
--
-- O defeito: reschedule_appointment_authorized barrava o cliente com
-- dz23_can_write, que lê dz23_plan_state; dz23_plan_state só devolve linha para
-- dono, membro, service_role ou sessão postgres/supabase_admin. Para o CLIENTE
-- vinha vazio, o coalesce dava false e TODO cliente recebia "shop_read_only",
-- com a loja ativa. Os testes SQL de antes não pegavam: eles conectam como
-- postgres, e dz23_can_write libera qualquer session_user postgres.
--
-- Aqui a chamada é a da API de verdade: session_user = authenticator (SET
-- SESSION AUTHORIZATION), papel authenticated e o JWT do cliente. Prova:
--   * loja em teste grátis (TRIAL): o cliente dono remarca (ok, horário novo);
--   * loja suspensa (RESTRICTED): o cliente dela continua barrado; só vencida, ele remarca (20261124003389)
--     (shop_read_only), nada muda;
--   * a mesma loja com plano pago em dia (FULL) e em carência (GRACE, o plano
--     venceu há menos de 3 dias): o cliente remarca;
--   * a loja ativa que é cancelada passa a barrar o mesmo cliente;
--   * outro cliente da mesma loja continua not_authorized.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- como a API chama: conexão do authenticator, papel authenticated, JWT do cliente
CREATE FUNCTION pg_temp.remarca_como(_uid uuid, _ap uuid, _inicio timestamptz)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_ok boolean;
  v_erro text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  SELECT r.ok, r.error INTO v_ok, v_erro
    FROM public.reschedule_appointment_authorized(_ap, _inicio) AS r;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN CASE WHEN v_ok THEN 'ok' ELSE coalesce(v_erro, 'sem erro') END;
END $f$;

DO $$
DECLARE
  v_dona_a constant uuid := gen_random_uuid();
  v_dona_b constant uuid := gen_random_uuid();
  v_u1 constant uuid := gen_random_uuid();   -- cliente da loja A (em teste grátis)
  v_u2 constant uuid := gen_random_uuid();   -- outro cliente da loja A
  v_u3 constant uuid := gen_random_uuid();   -- cliente da loja B (suspensa)
  v_loja_a uuid; v_loja_b uuid; v_prof_a uuid; v_prof_b uuid; v_serv_a uuid; v_serv_b uuid;
  v_c1 uuid; v_c2 uuid; v_c3 uuid; v_ap1 uuid; v_ap3 uuid;
  -- 08:00 locais daqui a 3 dias (fora de qualquer janela, dentro do expediente)
  v_ini constant timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo')
                                  + interval '3 days 8 hours') AT TIME ZONE 'America/Sao_Paulo';
  v_res text;
  v_agora timestamptz;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona_a, 'prova-ativa-dona-a-' || v_dona_a || '@teste.invalid'),
    (v_dona_b, 'prova-ativa-dona-b-' || v_dona_b || '@teste.invalid'),
    (v_u1, 'prova-ativa-u1-' || v_u1 || '@teste.invalid'),
    (v_u2, 'prova-ativa-u2-' || v_u2 || '@teste.invalid'),
    (v_u3, 'prova-ativa-u3-' || v_u3 || '@teste.invalid');
  -- A: teste grátis vigente (TRIAL); B: teste vencido e suspensa (RESTRICTED)
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona_a, 'Prova ativa A', 'prova-ativa-a-' || replace(v_dona_a::text, '-', ''),
          'active', now() + interval '7 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_a;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova ativa B', 'prova-ativa-b-' || replace(v_dona_b::text, '-', ''),
          'active', now() - interval '1 day', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_b;
  UPDATE public.shops SET suspensa_em = now() WHERE id = v_loja_b;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT l, d, '00:00', '00:00', false FROM unnest(ARRAY[v_loja_a, v_loja_b]) AS l, generate_series(0, 6) AS d
  ON CONFLICT (shop_id, weekday) DO UPDATE SET opens_at = '00:00', closes_at = '00:00',
    break_start = NULL, break_end = NULL, closed = false;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja_a, 'Ana', v_dona_a, true)
  RETURNING id INTO v_prof_a;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja_b, 'Bia', v_dona_b, true)
  RETURNING id INTO v_prof_b;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja_a, 'Corte', 80, 60)
  RETURNING id INTO v_serv_a;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja_b, 'Corte', 80, 60)
  RETURNING id INTO v_serv_b;
  -- vínculo por auth_user_id, como link_clients_to_auth_user cria em produção
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja_a, 'Cliente 1', '11900002571', v_u1)
  RETURNING id INTO v_c1;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja_a, 'Cliente 2', '11900002572', v_u2)
  RETURNING id INTO v_c2;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja_b, 'Cliente 3', '11900002573', v_u3)
  RETURNING id INTO v_c3;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja_a, v_prof_a, v_serv_a, v_c1, v_ini, v_ini + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_ap1;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja_b, v_prof_b, v_serv_b, v_c3, v_ini, v_ini + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_ap3;
  SET LOCAL session_replication_role = origin;

  -- o arranjo é o que o teste diz: A em teste grátis, B suspensa
  IF (SELECT access FROM private.brizu_plano_acesso(v_loja_a)) <> 'TRIAL'
     OR (SELECT access FROM private.brizu_plano_acesso(v_loja_b)) <> 'RESTRICTED' THEN
    RAISE EXCEPTION 'arranjo errado: A devia estar em TRIAL e B em RESTRICTED';
  END IF;

  -- loja ativa: o cliente dono remarca (antes da 2570: shop_read_only)
  v_res := pg_temp.remarca_como(v_u1, v_ap1, v_ini + interval '1 hour');
  IF v_res <> 'ok' THEN
    RAISE EXCEPTION 'loja ativa: o cliente devia remarcar, veio %', v_res;
  END IF;
  SELECT starts_at INTO v_agora FROM public.appointments WHERE id = v_ap1;
  IF v_agora <> v_ini + interval '1 hour' THEN
    RAISE EXCEPTION 'loja ativa: o horário devia ter mudado para %, está em %', v_ini + interval '1 hour', v_agora;
  END IF;

  -- outro cliente da mesma loja: continua sem permissão
  v_res := pg_temp.remarca_como(v_u2, v_ap1, v_ini + interval '2 hours');
  IF v_res <> 'not_authorized' THEN
    RAISE EXCEPTION 'outro cliente devia receber not_authorized, veio %', v_res;
  END IF;

  -- loja suspensa: o cliente dela continua barrado, e nada muda
  v_res := pg_temp.remarca_como(v_u3, v_ap3, v_ini + interval '1 hour');
  IF v_res <> 'shop_read_only' THEN
    RAISE EXCEPTION 'loja suspensa: o cliente devia receber shop_read_only, veio %', v_res;
  END IF;
  IF (SELECT starts_at FROM public.appointments WHERE id = v_ap3) <> v_ini THEN
    RAISE EXCEPTION 'loja suspensa: o horário não podia mudar';
  END IF;

  -- plano pago em dia (FULL): pro ativo, sem vencimento
  UPDATE public.shops SET plan = 'pro', plan_status = 'active', plan_expires_at = NULL,
                          trial_ends_at = NULL WHERE id = v_loja_a;
  IF (SELECT access FROM private.brizu_plano_acesso(v_loja_a)) <> 'FULL' THEN
    RAISE EXCEPTION 'arranjo errado: A devia estar em FULL';
  END IF;
  v_res := pg_temp.remarca_como(v_u1, v_ap1, v_ini + interval '4 hours');
  IF v_res <> 'ok' OR (SELECT starts_at FROM public.appointments WHERE id = v_ap1) <> v_ini + interval '4 hours' THEN
    RAISE EXCEPTION 'loja FULL: o cliente devia remarcar, veio %', v_res;
  END IF;

  -- carência (GRACE): o plano pago venceu há 1 dia, dentro dos 3 de carência
  UPDATE public.shops SET plan_expires_at = now() - interval '1 day' WHERE id = v_loja_a;
  IF (SELECT access FROM private.brizu_plano_acesso(v_loja_a)) <> 'GRACE' THEN
    RAISE EXCEPTION 'arranjo errado: A devia estar em GRACE';
  END IF;
  v_res := pg_temp.remarca_como(v_u1, v_ap1, v_ini + interval '1 hour');
  IF v_res <> 'ok' OR (SELECT starts_at FROM public.appointments WHERE id = v_ap1) <> v_ini + interval '1 hour' THEN
    RAISE EXCEPTION 'loja em carência: o cliente devia remarcar, veio %', v_res;
  END IF;

  -- cancelada, o mesmo cliente ainda remarca o que já tinha; suspensa, não
  UPDATE public.shops SET plan_status = 'canceled' WHERE id = v_loja_a;
  v_res := pg_temp.remarca_como(v_u1, v_ap1, v_ini + interval '2 hours');
  IF v_res <> 'ok' THEN
    RAISE EXCEPTION 'loja cancelada: o cliente devia remarcar o que já tinha, veio %', v_res;
  END IF;
  UPDATE public.shops SET suspensa_em = now() WHERE id = v_loja_a;
  v_res := pg_temp.remarca_como(v_u1, v_ap1, v_ini + interval '3 hours');
  IF v_res <> 'shop_read_only' THEN
    RAISE EXCEPTION 'loja suspensa: o cliente devia receber shop_read_only, veio %', v_res;
  END IF;
  IF (SELECT starts_at FROM public.appointments WHERE id = v_ap1) <> v_ini + interval '2 hours' THEN
    RAISE EXCEPTION 'loja suspensa: o horário não podia mudar';
  END IF;

  RAISE NOTICE 'cliente-remarca-loja-ativa: ok';
END $$;

ROLLBACK;
