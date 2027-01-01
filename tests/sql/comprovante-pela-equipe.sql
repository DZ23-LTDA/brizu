-- Comprovante pela equipe (20261124003272): dona, sócia, gerência e recepção do estabelecimento leem;
-- profissional, outro estabelecimento, cliente e anônimo não. Atendimento sem pagamento: lista vazia.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
-- Contraprova: com "professional" na lista de papéis, sem o filtro m.shop_id = s.id, ou com EXECUTE para anon,
-- este arquivo REPROVA.
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_prof_conta constant uuid := gen_random_uuid();
  v_outra constant uuid := gen_random_uuid();   -- dona de outro estabelecimento
  v_cliente constant uuid := gen_random_uuid();
  v_loja uuid; v_outra_loja uuid; v_prof uuid; v_serv uuid; v_ficha uuid; v_ag uuid; v_sem uuid;
  v_conta uuid;
  v_j jsonb;
  v_ini constant timestamptz := now() + interval '3 days';
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'equipe-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_socia, v_gerente, v_recepcao, v_prof_conta, v_outra, v_cliente]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Estúdio EQ', 'prova-eq-' || replace(v_dona::text, '-', '')) RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_outra, 'Outro', 'prova-eq-' || replace(v_outra::text, '-', '')) RETURNING id INTO v_outra_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'admin'), (v_loja, v_gerente, 'manager'), (v_loja, v_recepcao, 'reception'),
    (v_loja, v_prof_conta, 'professional'), (v_outra_loja, v_outra, 'owner');
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_prof_conta, true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  VALUES (v_loja, 'Cli', '11900000202', v_cliente) RETURNING id INTO v_ficha;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_ini, v_ini + interval '1 hour', 'confirmed', 80) RETURNING id INTO v_ag;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_ficha, v_ini + interval '2 hours', v_ini + interval '3 hours', 'confirmed', 80) RETURNING id INTO v_sem;
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      method, status, provider, refunded_cents, paid_at, created_at)
  VALUES (v_loja, v_ag, v_ficha, 'X', 'Corte', 8000, 'PIX', 'PAID', 'STRIPE', 0, now(), now());
  SET LOCAL session_replication_role = origin;

  FOREACH v_conta IN ARRAY ARRAY[v_dona, v_socia, v_gerente, v_recepcao] LOOP
    PERFORM pg_temp.como(v_conta);
    v_j := public.brizu_comprovante_pela_equipe(v_ag);
    IF (v_j->'comprovantes'->0->>'valor_centavos')::int IS DISTINCT FROM 8000 THEN
      RAISE EXCEPTION 'a equipe (%) deveria ler: %', v_conta, v_j;
    END IF;
    IF jsonb_array_length(public.brizu_comprovante_pela_equipe(v_sem)->'comprovantes') <> 0 THEN
      RAISE EXCEPTION 'sem pagamento pela internet: lista vazia';
    END IF;
    RESET ROLE;
  END LOOP;

  -- ataques: profissional, outro estabelecimento e a própria conta do cliente não leem por aqui
  FOREACH v_conta IN ARRAY ARRAY[v_prof_conta, v_outra, v_cliente] LOOP
    PERFORM pg_temp.como(v_conta);
    IF public.brizu_comprovante_pela_equipe(v_ag) IS NOT NULL OR public.brizu_comprovante_pela_equipe(v_sem) IS NOT NULL THEN
      RAISE EXCEPTION 'conta % não pode ler o comprovante pela equipe', v_conta;
    END IF;
    RESET ROLE;
  END LOOP;
  IF has_function_privilege('anon', 'public.brizu_comprovante_pela_equipe(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon não executa';
  END IF;
END $$;

ROLLBACK;
