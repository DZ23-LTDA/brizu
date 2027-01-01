-- Comprovante do sinal para quem pagou COMO CONVIDADO (20261124003271): o servidor passa loja e ficha
-- que saíram do token. Com os ids certos, devolve o MESMO comprovante da conta (mesmas chaves, sem id do
-- provedor); com loja ou ficha trocadas, agendamento inexistente ou ids nulos, NULL (a mesma resposta);
-- só service_role executa (anon e authenticated não, porque a função confia nos ids que recebe).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.um(_j jsonb) RETURNS jsonb LANGUAGE sql AS $f$ SELECT _j->'comprovantes'->0 $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_u1 constant uuid := gen_random_uuid();
  v_loja uuid; v_outra uuid; v_prof uuid; v_serv uuid;
  v_c_conv uuid; v_c_outro uuid; v_c_conta uuid;
  v_a_conv uuid; v_a_conta uuid; v_a_sem uuid;
  v_ini constant timestamptz := now() + interval '3 days';
  v_j jsonb; v_conta jsonb;
  v_chaves text[];
  v_esperadas constant text[] := ARRAY['estabelecimento', 'estado', 'estornado_centavos', 'horario',
    'fuso', 'metodo', 'moeda', 'numero', 'pago_em', 'servico', 'tipo', 'valor_centavos'];
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-convidado-dona-' || v_dona || '@teste.invalid'),
    (v_u1, 'prova-convidado-u1-' || v_u1 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Estúdio Convidado', 'prova-convidado-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Outra Loja', 'prova-convidado-b-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_outra;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_dona, true)
  RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60)
  RETURNING id INTO v_serv;
  -- convidado: ficha SEM conta; outro cliente da mesma loja; uma ficha com conta
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Convidado', '11900000031')
  RETURNING id INTO v_c_conv;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Outro', '11900000032')
  RETURNING id INTO v_c_outro;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Com conta', '11900000033', v_u1)
  RETURNING id INTO v_c_conta;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c_conv, v_ini, v_ini + interval '1 hour', 'confirmed', 80)
  RETURNING id INTO v_a_conv;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c_conta, v_ini + interval '2 hours', v_ini + interval '3 hours', 'confirmed', 80)
  RETURNING id INTO v_a_conta;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_c_conv, v_ini + interval '4 hours', v_ini + interval '5 hours', 'confirmed', 80)
  RETURNING id INTO v_a_sem;
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, customer_name, service_name, amount_cents,
      deposit_amount_cents, method, status, provider, provider_payment_id, provider_charge_id, refunded_cents, paid_at)
  VALUES (v_loja, v_a_conv, v_c_conv, 'Convidado', 'Corte', 3000, 3000, 'PIX', 'PAID', 'STRIPE', 'pi_secreto', 'ch_secreto', 0, now() - interval '1 hour'),
         (v_loja, v_a_conta, v_c_conta, 'Com conta', 'Corte', 3000, 3000, 'PIX', 'PAID', 'STRIPE', 'pi_secreto2', 'ch_secreto2', 0, now() - interval '1 hour');
  UPDATE public.appointments SET agendado_por = v_u1 WHERE id = v_a_conta;
  SET LOCAL session_replication_role = origin;

  -- permissões: só service_role
  IF has_function_privilege('anon', 'public.brizu_comprovante_do_convidado(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_comprovante_do_convidado(uuid,uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_comprovante_do_convidado(uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'só service_role deveria executar brizu_comprovante_do_convidado';
  END IF;

  -- como o servidor (service_role): ids certos devolvem o comprovante, sem dado do provedor
  SET LOCAL ROLE service_role;
  v_j := pg_temp.um(public.brizu_comprovante_do_convidado(v_a_conv, v_loja, v_c_conv));
  RESET ROLE;
  IF v_j IS NULL OR v_j->>'estado' <> 'pago' OR (v_j->>'valor_centavos')::int <> 3000
     OR v_j->>'estabelecimento' <> 'Estúdio Convidado' OR length(v_j->>'numero') <> 8 THEN
    RAISE EXCEPTION 'comprovante do convidado errado: %', v_j;
  END IF;
  SELECT array_agg(k ORDER BY k) INTO v_chaves FROM jsonb_object_keys(v_j) AS k;
  IF v_chaves IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(v_esperadas) e) THEN
    RAISE EXCEPTION 'só as chaves combinadas, veio %', v_chaves;
  END IF;
  IF v_j::text ILIKE '%secreto%' THEN RAISE EXCEPTION 'vazou dado do provedor: %', v_j; END IF;

  -- o MESMO comprovante da conta (a ficha com conta, lida pelo dono da conta, bate com a do servidor)
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_u1, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_conta := public.brizu_comprovante_do_sinal(v_a_conta);
  RESET ROLE;
  SET LOCAL ROLE service_role;
  v_j := public.brizu_comprovante_do_convidado(v_a_conta, v_loja, v_c_conta);
  RESET ROLE;
  IF v_j IS DISTINCT FROM v_conta OR v_conta IS NULL THEN
    RAISE EXCEPTION 'conta e servidor deveriam devolver o mesmo comprovante: % x %', v_conta, v_j;
  END IF;

  -- ids trocados, inexistentes e nulos: NULL
  SET LOCAL ROLE service_role;
  IF public.brizu_comprovante_do_convidado(v_a_conv, v_outra, v_c_conv) IS NOT NULL      -- loja trocada
     OR public.brizu_comprovante_do_convidado(v_a_conv, v_loja, v_c_outro) IS NOT NULL   -- ficha trocada
     OR public.brizu_comprovante_do_convidado(v_a_conv, v_loja, v_c_conta) IS NOT NULL   -- ficha de outra pessoa
     OR public.brizu_comprovante_do_convidado(gen_random_uuid(), v_loja, v_c_conv) IS NOT NULL
     OR public.brizu_comprovante_do_convidado(v_a_sem, v_loja, v_c_conv) IS NOT NULL      -- sem pagamento
     OR public.brizu_comprovante_do_convidado(NULL, v_loja, v_c_conv) IS NOT NULL
     OR public.brizu_comprovante_do_convidado(v_a_conv, NULL, v_c_conv) IS NOT NULL
     OR public.brizu_comprovante_do_convidado(v_a_conv, v_loja, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'combinação errada de ids deveria dar NULL';
  END IF;
  RESET ROLE;

  -- anon e authenticated de verdade não executam
  BEGIN
    SET LOCAL ROLE anon;
    PERFORM public.brizu_comprovante_do_convidado(v_a_conv, v_loja, v_c_conv);
    RESET ROLE;
    RAISE EXCEPTION 'anon não deveria executar brizu_comprovante_do_convidado';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_u1, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    PERFORM public.brizu_comprovante_do_convidado(v_a_conv, v_loja, v_c_conv);
    RESET ROLE;
    RAISE EXCEPTION 'authenticated não deveria executar brizu_comprovante_do_convidado';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
END $$;

ROLLBACK;
