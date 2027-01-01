-- Regra de agendamento ATIVO só para desconto e serviço (migração
-- 20261124001830), no banco EM VIGOR, com dados criados na transação:
--   - produto e cashback com o agendamento já CONCLUÍDO (fechado no caixa):
--     resgatam e debitam, sem mexer no agendamento;
--   - desconto ou serviço com o agendamento concluído: continuam recusados, sem débito;
--   - produto com agendamento de OUTRO cliente: continua recusado.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_loja uuid; v_cli uuid; v_outro uuid; v_serv uuid; v_prof uuid;
  v_apt uuid; v_apt_outro uuid;
  v_prod uuid; v_cash uuid; v_desc uuid; v_brinde uuid;
  v_erro text;
  r record; r2 record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dona, 'prova-resgate-caixa-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, city)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova resgate caixa', 'prova-resgate-caixa-' || replace(v_dona::text, '-', ''),
          'America/Sao_Paulo', 'active', 'Prova') RETURNING id INTO v_loja;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente', '11944440301')
    RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Outro', '11944440302')
    RETURNING id INTO v_outro;
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents, tier)
  VALUES (v_loja, v_cli, 1000, 1000, 'gold');
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active)
  VALUES (v_loja, 'Corte', 100, 30, true) RETURNING id INTO v_serv;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prova', true)
    RETURNING id INTO v_prof;
  -- agendamento JÁ CONCLUÍDO (fechado no caixa), no passado
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_serv, now() - interval '2 hours', now() - interval '90 minutes',
          100, 'completed') RETURNING id INTO v_apt;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_outro, v_prof, v_serv, now() - interval '4 hours', now() - interval '210 minutes',
          100, 'completed') RETURNING id INTO v_apt_outro;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, min_tier, active)
  VALUES (v_loja, 'Pomada', 'product', 100, 'bronze', true) RETURNING id INTO v_prod;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, cost_cashback_cents, min_tier, active)
  VALUES (v_loja, 'Cashback', 'cashback', 0, 300, 'bronze', true) RETURNING id INTO v_cash;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, discount_pct, min_tier, active)
  VALUES (v_loja, 'Desconto 10', 'discount', 100, 10, 'bronze', true) RETURNING id INTO v_desc;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, service_id, min_tier, active)
  VALUES (v_loja, 'Corte grátis', 'service', 100, v_serv, 'bronze', true) RETURNING id INTO v_brinde;
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- produto e cashback com o agendamento concluído: resgatam, sem mexer nele
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja, v_cli, v_prod, v_apt);
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_cash, v_apt);
  IF r.o_redemption_id IS NULL OR r2.o_redemption_id IS NULL
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 900
     OR (SELECT cashback_cents FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 700
     OR (SELECT price FROM public.appointments WHERE id = v_apt) <> 100
     OR (SELECT status::text FROM public.appointments WHERE id = v_apt) <> 'completed' THEN
    RAISE EXCEPTION 'produto e cashback com agendamento concluído deveriam resgatar: % / %',
      row_to_json(r), row_to_json(r2);
  END IF;

  -- desconto com o agendamento concluído: continua recusado, sem débito
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, v_apt);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'o agendamento não está ativo (cancelado, concluído, falta ou já terminou)'
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 900 THEN
    RAISE EXCEPTION 'desconto com agendamento concluído deveria continuar recusado: %', v_erro;
  END IF;

  -- serviço (o mesmo do agendamento) com o agendamento concluído: continua recusado
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_brinde, v_apt);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'o agendamento não está ativo (cancelado, concluído, falta ou já terminou)'
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 900
     OR (SELECT price FROM public.appointments WHERE id = v_apt) <> 100 THEN
    RAISE EXCEPTION 'serviço com agendamento concluído deveria continuar recusado: %', v_erro;
  END IF;

  -- produto com agendamento de OUTRO cliente: continua recusado
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_prod, v_apt_outro);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'appointment does not match shop and client'
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 900 THEN
    RAISE EXCEPTION 'agendamento de outro cliente deveria ser recusado: %', v_erro;
  END IF;

  RAISE NOTICE 'produto e cashback com agendamento concluído OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-resgate-caixa-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-resgate-caixa-%') THEN
    RAISE EXCEPTION 'a prova do resgate com agendamento concluído deixou dados para trás';
  END IF;
END $$;
