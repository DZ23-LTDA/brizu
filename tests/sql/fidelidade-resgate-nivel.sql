-- Resgate de fidelidade confere o NÍVEL (migração 20261124001800), no banco EM
-- VIGOR, com dados criados na transação:
--   - recompensa acima do nível da ficha: recusada ('nível insuficiente'), sem
--     débito nem registro de resgate;
--   - nível igual ou acima: passa e debita só a ficha da loja da recompensa;
--   - cliente/ficha de OUTRA loja e recompensa de OUTRA loja: recusados, sem
--     tocar a ficha de nenhuma das lojas;
--   - saldo insuficiente: recusado, sem débito;
--   - CONSUMO ÚNICO: a mesma recompensa no mesmo agendamento, de novo, devolve
--     o resgate existente (sem debitar nem reaplicar o desconto);
--   - CHAVE DE IDEMPOTÊNCIA: a mesma chave devolve o mesmo resgate; com outra
--     recompensa, recusa; chave nova = resgate novo; sem chave, como antes.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid;
  v_cli uuid; v_cli2 uuid;
  v_bronze uuid; v_silver uuid; v_gold uuid; v_vip uuid; v_cara uuid; v_outra uuid;
  v_erro text;
  r record; r2 record;
  v_serv uuid; v_prof uuid; v_apt uuid; v_desc uuid; v_cash uuid;
  v_sem_ficha uuid; v_gratis uuid;

  v_caso integer;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-resgate-nivel-' || v_dona || '@teste.invalid'),
    (v_dona2, 'prova-resgate-nivel-' || v_dona2 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, city)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova resgate nível', 'prova-resgate-nivel-' || replace(v_dona::text, '-', ''),
          'America/Sao_Paulo', 'active', 'Prova') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, city)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova resgate nível B', 'prova-resgate-nivel-' || replace(v_dona2::text, '-', ''),
          'America/Sao_Paulo', 'active', 'Prova') RETURNING id INTO v_loja2;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente A', '11944440001')
    RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja2, 'Cliente B', '11944440002')
    RETURNING id INTO v_cli2;
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents, tier)
  VALUES (v_loja, v_cli, 1000, 0, 'silver'), (v_loja2, v_cli2, 1000, 0, 'vip');
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, min_tier, active)
  VALUES (v_loja, 'Bronze', 'product', 100, 'bronze', true) RETURNING id INTO v_bronze;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, min_tier, active)
  VALUES (v_loja, 'Silver', 'product', 100, 'silver', true) RETURNING id INTO v_silver;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, min_tier, active)
  VALUES (v_loja, 'Gold', 'product', 100, 'gold', true) RETURNING id INTO v_gold;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, min_tier, active)
  VALUES (v_loja, 'Vip', 'product', 100, 'vip', true) RETURNING id INTO v_vip;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, min_tier, active)
  VALUES (v_loja, 'Cara', 'product', 5000, 'bronze', true) RETURNING id INTO v_cara;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, min_tier, active)
  VALUES (v_loja2, 'Da outra loja', 'product', 100, 'bronze', true) RETURNING id INTO v_outra;
  SET LOCAL session_replication_role = origin;

  -- o servidor chama como service_role
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- 1) acima do nível (silver pedindo gold e vip): recusa, sem débito
  FOREACH v_caso IN ARRAY ARRAY[1, 2] LOOP
    v_erro := NULL;
    BEGIN
      PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli,
        CASE v_caso WHEN 1 THEN v_gold ELSE v_vip END);
    EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
    END;
    IF v_erro IS NULL OR v_erro NOT LIKE 'nível insuficiente: silver, necessário %' THEN
      RAISE EXCEPTION 'recompensa acima do nível deveria ser recusada (caso %): %', v_caso, v_erro;
    END IF;
  END LOOP;
  IF (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 1000
     OR EXISTS (SELECT 1 FROM public.loyalty_redemptions WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.loyalty_transactions WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'a recusa por nível não pode debitar nem registrar resgate';
  END IF;

  -- 2) nível igual (silver) e abaixo (bronze): passa, debita a ficha da loja
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja, v_cli, v_silver);
  IF r.o_redemption_id IS NULL OR r.o_cost_points <> 100 THEN
    RAISE EXCEPTION 'nível igual deveria resgatar: %', row_to_json(r);
  END IF;
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja, v_cli, v_bronze);
  IF r.o_redemption_id IS NULL
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 800
     OR (SELECT count(*) FROM public.loyalty_redemptions WHERE shop_id = v_loja) <> 2 THEN
    RAISE EXCEPTION 'nível acima do exigido deveria resgatar e debitar: %', row_to_json(r);
  END IF;

  -- 3) outra loja: cliente da loja B pela loja A, e recompensa da loja B pela
  --    loja A — recusados, sem tocar as fichas
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli2, v_bronze);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'client does not belong to shop' THEN
    RAISE EXCEPTION 'cliente/ficha de outra loja deveria ser recusado: %', v_erro;
  END IF;
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_outra);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'recompensa de outro shop' THEN
    RAISE EXCEPTION 'recompensa de outra loja deveria ser recusada: %', v_erro;
  END IF;
  IF (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja2 AND client_id = v_cli2) <> 1000
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 800
     OR EXISTS (SELECT 1 FROM public.loyalty_redemptions WHERE shop_id = v_loja2) THEN
    RAISE EXCEPTION 'resgate entre lojas não pode tocar nenhuma ficha';
  END IF;

  -- 4) saldo insuficiente: recusa, sem débito
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_cara);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS NULL OR v_erro NOT LIKE 'saldo insuficiente:%'
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 800 THEN
    RAISE EXCEPTION 'saldo insuficiente deveria recusar sem débito: %', v_erro;
  END IF;

  -- 5) vip resgata vip (topo da hierarquia), na ficha da loja B
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja2, v_cli2, v_outra);
  UPDATE public.loyalty_rewards SET min_tier = 'vip' WHERE id = v_outra;
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja2, v_cli2, v_outra);
  IF r.o_redemption_id IS NULL
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja2 AND client_id = v_cli2) <> 800
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 800 THEN
    RAISE EXCEPTION 'vip deveria resgatar recompensa vip só na ficha da própria loja: %', row_to_json(r);
  END IF;

  -- 6) CONSUMO ÚNICO por agendamento: o 2º resgate da mesma recompensa no
  --    mesmo agendamento devolve o 1º, sem debitar nem reaplicar o desconto
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active)
  VALUES (v_loja, 'Prova resgate', 100, 30, true) RETURNING id INTO v_serv;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prova', true)
    RETURNING id INTO v_prof;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_serv, now() + interval '2 days',
          now() + interval '2 days 30 minutes', 100, 'confirmed')
  RETURNING id INTO v_apt;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, discount_pct, min_tier, active)
  VALUES (v_loja, 'Desconto 10', 'discount', 100, 10, 'bronze', true) RETURNING id INTO v_desc;
  SET LOCAL session_replication_role = origin;
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, v_apt);
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, v_apt);
  IF r.o_redemption_id IS NULL OR r2.o_redemption_id IS DISTINCT FROM r.o_redemption_id
     OR r2.o_applied_value_cents IS DISTINCT FROM 1000
     OR (SELECT price FROM public.appointments WHERE id = v_apt) <> 90
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 700
     OR (SELECT count(*) FROM public.loyalty_redemptions WHERE appointment_id = v_apt) <> 1
     OR (SELECT count(*) FROM public.loyalty_transactions
          WHERE shop_id = v_loja AND client_id = v_cli AND appointment_id = v_apt) <> 1 THEN
    RAISE EXCEPTION 'o 2º resgate no mesmo agendamento deveria devolver o 1º sem debitar: % / %',
      row_to_json(r), row_to_json(r2);
  END IF;
  -- consumo único com uma chave NOVA: devolve o 1º e passa a guardar a chave
  --    (reusá-la noutro resgate é recusado)
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, v_apt, NULL, NULL, 'intencao-apt-1');
  IF r2.o_redemption_id IS DISTINCT FROM r.o_redemption_id
     OR (SELECT idempotency_key FROM public.loyalty_redemptions WHERE id = r.o_redemption_id)
          IS DISTINCT FROM 'intencao-apt-1' THEN
    RAISE EXCEPTION 'o consumo único deveria guardar a chave nova no resgate devolvido: %', row_to_json(r2);
  END IF;
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_bronze, NULL, NULL, NULL, 'intencao-apt-1');
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'chave de idempotência já usada em outro resgate' THEN
    RAISE EXCEPTION 'a chave guardada no consumo único deveria barrar outro resgate: %', v_erro;
  END IF;
  -- OUTRA recompensa no mesmo agendamento segue a regra normal (debita)
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_bronze, v_apt);
  IF r2.o_redemption_id IS NULL OR r2.o_redemption_id = r.o_redemption_id
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 600 THEN
    RAISE EXCEPTION 'outra recompensa no mesmo agendamento deveria resgatar: %', row_to_json(r2);
  END IF;

  -- 7) CHAVE DE IDEMPOTÊNCIA (sem agendamento): a mesma chave devolve o mesmo
  --    resgate, sem debitar de novo; a mesma chave para outra recompensa é
  --    recusada; chaves diferentes são resgates diferentes; sem chave, como antes
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, cost_cashback_cents, min_tier, active)
  VALUES (v_loja, 'Cashback', 'cashback', 0, 300, 'bronze', true) RETURNING id INTO v_cash;
  UPDATE public.loyalty_accounts SET cashback_cents = 1000 WHERE shop_id = v_loja AND client_id = v_cli;
  SET LOCAL session_replication_role = origin;
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja, v_cli, v_cash, NULL, NULL, NULL, 'intencao-0001');
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_cash, NULL, NULL, NULL, 'intencao-0001');
  IF r.o_redemption_id IS NULL OR r2.o_redemption_id IS DISTINCT FROM r.o_redemption_id
     OR r2.o_applied_value_cents IS DISTINCT FROM 300
     OR (SELECT cashback_cents FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 700
     OR (SELECT count(*) FROM public.loyalty_redemptions WHERE idempotency_key = 'intencao-0001') <> 1 THEN
    RAISE EXCEPTION 'a mesma chave deveria devolver o mesmo resgate sem debitar: % / %',
      row_to_json(r), row_to_json(r2);
  END IF;
  -- o retry da mesma chave devolve o resgate mesmo com o saldo já zerado e a
  -- recompensa desativada depois (a repetição é decidida antes dessas checagens)
  UPDATE public.loyalty_accounts SET cashback_cents = 0 WHERE shop_id = v_loja AND client_id = v_cli;
  UPDATE public.loyalty_rewards SET active = false WHERE id = v_cash;
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_cash, NULL, NULL, NULL, 'intencao-0001');
  IF r2.o_redemption_id IS DISTINCT FROM r.o_redemption_id
     OR (SELECT cashback_cents FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 0 THEN
    RAISE EXCEPTION 'o retry deveria devolver o resgate mesmo sem saldo e com a recompensa inativa: %', row_to_json(r2);
  END IF;
  UPDATE public.loyalty_accounts SET cashback_cents = 700 WHERE shop_id = v_loja AND client_id = v_cli;
  UPDATE public.loyalty_rewards SET active = true WHERE id = v_cash;
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_bronze, NULL, NULL, NULL, 'intencao-0001');
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'chave de idempotência já usada em outro resgate' THEN
    RAISE EXCEPTION 'a mesma chave para outra recompensa deveria ser recusada: %', v_erro;
  END IF;
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_cash, NULL, NULL, NULL, 'intencao-0002');
  IF r2.o_redemption_id IS NULL OR r2.o_redemption_id = r.o_redemption_id
     OR (SELECT cashback_cents FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 400 THEN
    RAISE EXCEPTION 'outra chave deveria ser outro resgate: %', row_to_json(r2);
  END IF;
  -- sem chave (quem ainda não manda): resgata como antes
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_cash);
  IF r2.o_redemption_id IS NULL
     OR (SELECT cashback_cents FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 100 THEN
    RAISE EXCEPTION 'sem chave o resgate deveria seguir como antes: %', row_to_json(r2);
  END IF;
  -- chave curta demais: recusada antes de qualquer débito
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_bronze, NULL, NULL, NULL, 'curta');
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'chave de idempotência inválida' THEN
    RAISE EXCEPTION 'chave inválida deveria ser recusada: %', v_erro;
  END IF;
  -- a assinatura de 6 parâmetros não existe mais (sem sobrecarga ambígua)
  IF to_regprocedure('public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'a assinatura antiga de redeem_reward_safe deveria ter saído';
  END IF;

  -- 8) cliente SEM ficha: a função cria a ficha (nível bronze, pelo DEFAULT da
  --    coluna) e o resgate bronze passa — o nível nunca nasce nulo
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente sem ficha', '11944440009')
    RETURNING id INTO v_sem_ficha;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, min_tier, active)
  VALUES (v_loja, 'Brinde de boas-vindas', 'product', 0, 'bronze', true) RETURNING id INTO v_gratis;
  SET LOCAL session_replication_role = origin;
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_sem_ficha, v_gratis);
  IF r2.o_redemption_id IS NULL
     OR (SELECT tier FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_sem_ficha)
          IS DISTINCT FROM 'bronze' THEN
    RAISE EXCEPTION 'cliente sem ficha deveria resgatar recompensa bronze com a ficha nova em bronze: %',
      row_to_json(r2);
  END IF;

  -- 9) permissões inalteradas: só o servidor executa
  IF has_function_privilege('anon', 'public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'redeem_reward_safe deveria ser só do service_role';
  END IF;

  RAISE NOTICE 'resgate de fidelidade por nível OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-resgate-nivel-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-resgate-nivel-%') THEN
    RAISE EXCEPTION 'a prova do resgate por nível deixou dados para trás';
  END IF;
END $$;
