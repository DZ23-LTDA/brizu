-- Recompensa de DESCONTO ou SERVIÇO exige agendamento (migração
-- 20261124001810), no banco EM VIGOR, com dados criados na transação:
--   - desconto e serviço SEM agendamento: recusados com motivo claro, sem
--     debitar nem registrar resgate ou transação;
--   - desconto e serviço COM agendamento: resgatam e aplicam;
--   - produto e cashback sem agendamento: resgatam como antes;
--   - uma linha de resgate não gravada pela RPC não é devolvida pela chave.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_loja uuid; v_cli uuid; v_serv uuid; v_brinde uuid; v_prof uuid; v_apt uuid; v_apt2 uuid;
  v_desc uuid; v_servico uuid; v_prod uuid; v_cash uuid; v_legado uuid;
  v_erro text;
  r record; r2 record;
  v_caso text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dona, 'prova-resgate-agenda-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, city)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova resgate agenda', 'prova-resgate-agenda-' || replace(v_dona::text, '-', ''),
          'America/Sao_Paulo', 'active', 'Prova') RETURNING id INTO v_loja;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente', '11944440101')
    RETURNING id INTO v_cli;
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents, tier)
  VALUES (v_loja, v_cli, 1000, 1000, 'gold');
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active)
  VALUES (v_loja, 'Corte', 100, 30, true) RETURNING id INTO v_serv;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active)
  VALUES (v_loja, 'Barba brinde', 40, 30, true) RETURNING id INTO v_brinde;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prova', true)
    RETURNING id INTO v_prof;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_serv, now() + interval '2 days',
          now() + interval '2 days 30 minutes', 100, 'confirmed') RETURNING id INTO v_apt;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_brinde, now() + interval '3 days',
          now() + interval '3 days 30 minutes', 100, 'confirmed') RETURNING id INTO v_apt2;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, discount_pct, min_tier, active)
  VALUES (v_loja, 'Desconto 10', 'discount', 100, 10, 'bronze', true) RETURNING id INTO v_desc;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, service_id, min_tier, active)
  VALUES (v_loja, 'Barba grátis', 'service', 100, v_brinde, 'bronze', true) RETURNING id INTO v_servico;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, min_tier, active)
  VALUES (v_loja, 'Pomada', 'product', 100, 'bronze', true) RETURNING id INTO v_prod;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, cost_cashback_cents, min_tier, active)
  VALUES (v_loja, 'Cashback', 'cashback', 0, 300, 'bronze', true) RETURNING id INTO v_cash;
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- 1) desconto e serviço SEM agendamento: recusa, sem débito nem registro
  FOREACH v_caso IN ARRAY ARRAY['desconto', 'servico'] LOOP
    v_erro := NULL;
    BEGIN
      PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli,
        CASE v_caso WHEN 'desconto' THEN v_desc ELSE v_servico END);
    EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
    END;
    IF v_erro IS DISTINCT FROM 'recompensa de desconto ou serviço exige um agendamento' THEN
      RAISE EXCEPTION '% sem agendamento deveria ser recusado: %', v_caso, v_erro;
    END IF;
  END LOOP;
  IF (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 1000
     OR EXISTS (SELECT 1 FROM public.loyalty_redemptions WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.loyalty_transactions WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'a recusa sem agendamento não pode debitar nem registrar';
  END IF;

  -- 2) COM agendamento: desconto e serviço resgatam e aplicam
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, v_apt);
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_servico, v_apt2);
  IF r.o_redemption_id IS NULL OR r2.o_redemption_id IS NULL
     OR (SELECT price FROM public.appointments WHERE id = v_apt) <> 90
     OR (SELECT price FROM public.appointments WHERE id = v_apt2) <> 0
     OR (SELECT service_id FROM public.appointments WHERE id = v_apt2) IS DISTINCT FROM v_brinde
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 800 THEN
    RAISE EXCEPTION 'desconto e serviço com agendamento deveriam resgatar e aplicar: % / %',
      row_to_json(r), row_to_json(r2);
  END IF;

  -- 3) produto e cashback sem agendamento: como antes
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja, v_cli, v_prod);
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_cash);
  IF r.o_redemption_id IS NULL OR r2.o_redemption_id IS NULL
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 700
     OR (SELECT cashback_cents FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 700 THEN
    RAISE EXCEPTION 'produto e cashback sem agendamento deveriam resgatar: % / %',
      row_to_json(r), row_to_json(r2);
  END IF;

  -- 4) uma linha de resgate que NÃO foi gravada pela RPC (antiga, ou forjada
  --    quando a equipe podia gravar direto) não é devolvida pela chave: recusa,
  --    sem debitar (migração 20261124001820)
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.loyalty_redemptions (shop_id, client_id, reward_id, points_spent,
                                          cashback_spent_cents, applied_value_cents, idempotency_key)
  VALUES (v_loja, v_cli, v_desc, 100, 0, 0, 'intencao-legado-01') RETURNING id INTO v_legado;
  SET LOCAL session_replication_role = origin;
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, NULL, NULL, NULL, 'intencao-legado-01');
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'chave de idempotência já usada em outro resgate'
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 700 THEN
    RAISE EXCEPTION 'linha não gravada pela RPC não pode ser devolvida pela chave: %', v_erro;
  END IF;

  RAISE NOTICE 'resgate de desconto/serviço exige agendamento OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-resgate-agenda-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-resgate-agenda-%') THEN
    RAISE EXCEPTION 'a prova do resgate com agendamento deixou dados para trás';
  END IF;
END $$;
