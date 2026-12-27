-- Produto e cashback NÃO aceitam agendamento cancelado nem falta (migração
-- 20261124001840), no banco EM VIGOR, com dados criados na transação:
--   - produto com agendamento cancelado e cashback com falta: recusados, sem débito;
--   - produto e cashback com agendamento pendente e confirmado: resgatam;
--   - resgate feito com o agendamento confirmado e repetido (mesma chave)
--     depois do cancelamento: devolve o mesmo resgate, sem debitar de novo;
--   - novo resgate no agendamento já cancelado: recusado.
-- (Concluído aceita: tests/sql/fidelidade-resgate-produto-agendamento-concluido.sql.)
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_loja uuid; v_cli uuid; v_serv uuid; v_prof uuid;
  v_apt_cancel uuid; v_apt_falta uuid; v_apt_pend uuid; v_apt_conf uuid;
  v_prod uuid; v_cash uuid;
  v_erro text;
  v_pontos integer; v_cashback integer;
  r record; r2 record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dona, 'prova-resgate-cancel-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, city)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova resgate cancelado', 'prova-resgate-cancel-' || replace(v_dona::text, '-', ''),
          'America/Sao_Paulo', 'active', 'Prova') RETURNING id INTO v_loja;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente', '11944440401')
    RETURNING id INTO v_cli;
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents, tier)
  VALUES (v_loja, v_cli, 1000, 1000, 'gold');
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active)
  VALUES (v_loja, 'Corte', 100, 30, true) RETURNING id INTO v_serv;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prova', true)
    RETURNING id INTO v_prof;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_serv, now() + interval '1 hour', now() + interval '90 minutes',
          100, 'canceled') RETURNING id INTO v_apt_cancel;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_serv, now() - interval '6 hours', now() - interval '330 minutes',
          100, 'no_show') RETURNING id INTO v_apt_falta;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_serv, now() + interval '3 hours', now() + interval '210 minutes',
          100, 'pending') RETURNING id INTO v_apt_pend;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_serv, now() + interval '5 hours', now() + interval '330 minutes',
          100, 'confirmed') RETURNING id INTO v_apt_conf;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, min_tier, active)
  VALUES (v_loja, 'Pomada', 'product', 100, 'bronze', true) RETURNING id INTO v_prod;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, cost_cashback_cents, min_tier, active)
  VALUES (v_loja, 'Cashback', 'cashback', 0, 300, 'bronze', true) RETURNING id INTO v_cash;
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- produto com agendamento CANCELADO: recusado, sem débito
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_prod, v_apt_cancel);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'o agendamento foi cancelado ou o cliente faltou'
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 1000
     OR EXISTS (SELECT 1 FROM public.loyalty_redemptions WHERE appointment_id = v_apt_cancel) THEN
    RAISE EXCEPTION 'produto com agendamento cancelado deveria ser recusado: %', v_erro;
  END IF;

  -- cashback com FALTA: recusado, sem débito
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_cash, v_apt_falta);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'o agendamento foi cancelado ou o cliente faltou'
     OR (SELECT cashback_cents FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 1000
     OR EXISTS (SELECT 1 FROM public.loyalty_redemptions WHERE appointment_id = v_apt_falta) THEN
    RAISE EXCEPTION 'cashback com falta deveria ser recusado: %', v_erro;
  END IF;

  -- produto e cashback com agendamento PENDENTE: resgatam
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja, v_cli, v_prod, v_apt_pend);
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_cash, v_apt_pend);
  IF r.o_redemption_id IS NULL OR r2.o_redemption_id IS NULL
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 900
     OR (SELECT cashback_cents FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 700 THEN
    RAISE EXCEPTION 'produto e cashback com agendamento pendente deveriam resgatar: % / %',
      row_to_json(r), row_to_json(r2);
  END IF;

  -- produto com agendamento CONFIRMADO: resgata (com chave de intenção)
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja, v_cli, v_prod, v_apt_conf, NULL, NULL,
                                                 'intencao-cancel-01');
  IF r.o_redemption_id IS NULL
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 800 THEN
    RAISE EXCEPTION 'produto com agendamento confirmado deveria resgatar: %', row_to_json(r);
  END IF;

  -- o agendamento é cancelado DEPOIS do resgate (gatilhos podem mexer no
  -- saldo: compara antes e depois da repetição)
  UPDATE public.appointments SET status = 'canceled' WHERE id = v_apt_conf;
  SELECT points, cashback_cents INTO v_pontos, v_cashback
    FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli;

  -- a repetição da MESMA intenção devolve o mesmo resgate, sem debitar
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_prod, v_apt_conf, NULL, NULL,
                                                  'intencao-cancel-01');
  IF r2.o_redemption_id IS DISTINCT FROM r.o_redemption_id
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> v_pontos THEN
    RAISE EXCEPTION 'repetição após o cancelamento deveria devolver o mesmo resgate: % / %',
      row_to_json(r), row_to_json(r2);
  END IF;

  -- um NOVO resgate no agendamento já cancelado: recusado, sem débito
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_cash, v_apt_conf);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'o agendamento foi cancelado ou o cliente faltou'
     OR (SELECT cashback_cents FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> v_cashback THEN
    RAISE EXCEPTION 'novo resgate no agendamento cancelado deveria ser recusado: %', v_erro;
  END IF;

  RAISE NOTICE 'produto e cashback recusam cancelado e falta OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-resgate-cancel-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-resgate-cancel-%') THEN
    RAISE EXCEPTION 'a prova do resgate com agendamento cancelado deixou dados para trás';
  END IF;
END $$;
