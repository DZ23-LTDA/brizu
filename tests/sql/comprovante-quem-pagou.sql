-- Comprovante na conta só para quem pagou (20261124003272, R64): só quem FEZ o agendamento logada
-- (agendado_por) lê; a ficha não basta (convidado que usa a ficha de outra pessoa, número reciclado, telefone
-- trocado pela equipe). Quem agenda logada na própria ficha ganha agendado_por sozinho. Estorno pendente é
-- "devolução em andamento"; dois pagamentos aparecem; pagamento integral é "pagamento".
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_a constant uuid := gen_random_uuid();   -- agenda logado na ficha de B
  v_b constant uuid := gen_random_uuid();   -- dono da ficha
  v_c constant uuid := gen_random_uuid();   -- conta que herda o número (ficha muda de conta)
  v_loja uuid; v_prof uuid; v_serv uuid; v_ficha uuid;
  v_ag_a uuid; v_ag_conv uuid; v_ag_auto uuid; v_ag_outro uuid;
  v_pg uuid;
  v_j jsonb;
  v_ini constant timestamptz := now() + interval '3 days';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'quem-pagou-dona-' || v_dona || '@teste.invalid'), (v_a, 'qp-a-' || v_a || '@teste.invalid'),
    (v_b, 'qp-b-' || v_b || '@teste.invalid'), (v_c, 'qp-c-' || v_c || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Estúdio QP', 'prova-qp-' || replace(v_dona::text, '-', '')) RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_dona, true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  VALUES (v_loja, 'Ficha B', '11900000201', v_b) RETURNING id INTO v_ficha;
  -- A agendou logado na ficha de B; um convidado usou a ficha de B (sem agendado_por)
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, agendado_por)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_ini, v_ini + interval '1 hour', 'confirmed', 80, v_a) RETURNING id INTO v_ag_a;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_ini + interval '2 hours', v_ini + interval '3 hours', 'confirmed', 80) RETURNING id INTO v_ag_conv;
  INSERT INTO public.customer_payments (id, shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      method, status, provider, refunded_cents, paid_at, created_at)
  VALUES ('c0ffee12-3456-4789-8abc-def012345678', v_loja, v_ag_a, v_ficha, 'X', 'Corte', 8000, 'PIX', 'PAID', 'STRIPE', 0,
          now() - interval '1 day', now() - interval '1 day');
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      method, status, provider, refunded_cents, paid_at, created_at)
  VALUES (v_loja, v_ag_conv, v_ficha, 'X', 'Corte', 3000, 'PIX', 'PAID', 'STRIPE', 0, now() - interval '2 days', now() - interval '2 days');
  SET LOCAL session_replication_role = origin;

  -- A lê o que pagou (integral é "pagamento"; o número é o mesmo que a loja vê no painel)
  PERFORM pg_temp.como(v_a);
  v_j := public.brizu_comprovante_do_sinal(v_ag_a)->'comprovantes';
  IF v_j->0->>'tipo' <> 'pagamento' OR (v_j->0->>'valor_centavos')::int <> 8000 OR v_j->0->>'numero' <> 'C0FFEE12' THEN
    RAISE EXCEPTION 'A deveria ler o seu pagamento integral, número C0FFEE12: %', v_j;
  END IF;
  RESET ROLE;
  -- B (dono da ficha) não lê nem o de A nem o do convidado que usou a sua ficha, e a lista não revela nada
  PERFORM pg_temp.como(v_b);
  IF public.brizu_comprovante_do_sinal(v_ag_a) IS NOT NULL OR public.brizu_comprovante_do_sinal(v_ag_conv) IS NOT NULL THEN
    RAISE EXCEPTION 'a ficha não basta: B não pode ler pagamento que não fez';
  END IF;
  IF public.brizu_agendamentos_com_comprovante(ARRAY[v_ag_a, v_ag_conv]) <> ARRAY[]::uuid[] THEN
    RAISE EXCEPTION 'a lista de B não pode revelar pagamento';
  END IF;
  RESET ROLE;
  -- número reciclado: a ficha passa a outra conta; ela não lê nada
  SET LOCAL session_replication_role = replica;
  UPDATE public.clients SET auth_user_id = v_c WHERE id = v_ficha;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(v_c);
  IF public.brizu_comprovante_do_sinal(v_ag_a) IS NOT NULL OR public.brizu_comprovante_do_sinal(v_ag_conv) IS NOT NULL
     OR public.brizu_agendamentos_com_comprovante(ARRAY[v_ag_a, v_ag_conv]) <> ARRAY[]::uuid[] THEN
    RAISE EXCEPTION 'a conta nova não lê pagamento de ninguém';
  END IF;
  RESET ROLE;

  -- quem agenda logado na PRÓPRIA ficha ganha agendado_por sozinho (ex.: book_appointment_customer)
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_c, 'role', 'authenticated')::text, true);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_ini + interval '4 hours', v_ini + interval '5 hours', 'confirmed', 80)
  RETURNING id INTO v_ag_auto;
  IF (SELECT agendado_por FROM public.appointments WHERE id = v_ag_auto) IS DISTINCT FROM v_c THEN
    RAISE EXCEPTION 'agendado_por deveria ser a conta que criou na própria ficha';
  END IF;
  -- equipe (ou outra pessoa) criando na ficha de alguém: nada
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dona, 'role', 'authenticated')::text, true);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_ini + interval '6 hours', v_ini + interval '7 hours', 'confirmed', 80)
  RETURNING id INTO v_ag_outro;
  IF (SELECT agendado_por FROM public.appointments WHERE id = v_ag_outro) IS NOT NULL THEN
    RAISE EXCEPTION 'quem não é o dono da ficha não vira agendado_por';
  END IF;
  PERFORM set_config('request.jwt.claims', '', true);

  -- dois pagamentos e estorno pendente
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      method, status, provider, refunded_cents, paid_at, created_at)
  VALUES (v_loja, v_ag_a, v_ficha, 'X', 'Corte', 5000, 'CARD', 'PAID', 'STRIPE', 0, now(), now())
  RETURNING id INTO v_pg;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.customer_payment_refunds (payment_id, shop_id, amount_cents, status, idempotency_key)
  VALUES (v_pg, v_loja, 1500, 'PENDING', 'prova-' || gen_random_uuid());
  PERFORM pg_temp.como(v_a);
  v_j := public.brizu_comprovante_do_sinal(v_ag_a)->'comprovantes';
  IF jsonb_array_length(v_j) <> 2 OR (v_j->0->>'valor_centavos')::int <> 5000
     OR v_j->0->>'estado' <> 'devolucao_em_andamento' OR (v_j->0->>'estorno_em_andamento_centavos')::int <> 1500
     OR v_j->1->>'estado' <> 'pago' THEN
    RAISE EXCEPTION 'dois pagamentos com devolução em andamento: %', v_j;
  END IF;
  RESET ROLE;
  UPDATE public.customer_payment_refunds SET status = 'FAILED' WHERE payment_id = v_pg;
  PERFORM pg_temp.como(v_a);
  IF public.brizu_comprovante_do_sinal(v_ag_a)->'comprovantes'->0->>'estado' <> 'pago' THEN
    RAISE EXCEPTION 'estorno que falhou não muda o estado';
  END IF;
  RESET ROLE;
END $$;

ROLLBACK;
