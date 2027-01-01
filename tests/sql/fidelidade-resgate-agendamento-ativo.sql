-- Resgate com agendamento ATIVO, brinde do MESMO serviço e snapshot dos termos
-- (migração 20261124001820), no banco EM VIGOR, com dados criados na transação:
--   1) agendamento cancelado, concluído, falta ou já terminado: recusa sem
--      debitar; em andamento (começou e não terminou) ainda vale;
--   2) brinde de serviço em agendamento de OUTRO serviço: recusa sem debitar;
--      no mesmo serviço, zera o preço SEM trocar o serviço; um 2º benefício no
--      agendamento já zerado recusa sem debitar;
--   3) snapshot: o resgate grava tipo, desconto e serviço; o replay devolve o
--      snapshot mesmo com a recompensa editada; uma linha de resgate NÃO
--      gravada pela RPC (antiga ou forjada) nunca vale: pela chave recusa, no
--      consumo único falha fechada sem debitar;
--   4) o replay de resgate já feito vale mesmo com o agendamento concluído,
--      a recompensa ou o serviço desativados depois;
--   5) só a RPC grava resgate (a equipe só lê) e o replay só aceita linha
--      gravada pela RPC: linha antiga/forjada não vale como benefício.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_loja uuid; v_cli uuid; v_corte uuid; v_barba uuid; v_prof uuid;
  v_desc uuid; v_brinde uuid;
  v_apt uuid; v_status text; v_erro text;
  r record; r2 record; v_legado uuid; v_pontos integer; v_brinde2 uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dona, 'prova-resgate-ativo-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, plan_status, city)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova resgate ativo', 'prova-resgate-ativo-' || replace(v_dona::text, '-', ''),
          'America/Sao_Paulo', 'active', 'Prova') RETURNING id INTO v_loja;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente', '11944440201')
    RETURNING id INTO v_cli;
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents, tier)
  VALUES (v_loja, v_cli, 1000, 0, 'gold');
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active)
  VALUES (v_loja, 'Corte', 100, 30, true) RETURNING id INTO v_corte;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active)
  VALUES (v_loja, 'Barba', 40, 30, true) RETURNING id INTO v_barba;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Prova', true)
    RETURNING id INTO v_prof;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, discount_pct, min_tier, active)
  VALUES (v_loja, 'Desconto 10', 'discount', 100, 10, 'bronze', true) RETURNING id INTO v_desc;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, service_id, min_tier, active)
  VALUES (v_loja, 'Barba grátis', 'service', 100, v_barba, 'bronze', true) RETURNING id INTO v_brinde;
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- 1) agendamento inativo ou já terminado: recusa, sem débito nem registro
  FOREACH v_status IN ARRAY ARRAY['canceled', 'completed', 'no_show', 'passado'] LOOP
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                     ends_at, price, status)
    VALUES (v_loja, v_cli, v_prof, v_corte,
            CASE v_status WHEN 'passado' THEN now() - interval '2 hours' ELSE now() + interval '1 day' END,
            CASE v_status WHEN 'passado' THEN now() - interval '90 minutes' ELSE now() + interval '1 day 30 minutes' END,
            100, (CASE v_status WHEN 'passado' THEN 'confirmed' ELSE v_status END)::public.appointment_status)
    RETURNING id INTO v_apt;
    SET LOCAL session_replication_role = origin;
    v_erro := NULL;
    BEGIN
      PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, v_apt);
    EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
    END;
    IF v_erro IS DISTINCT FROM 'o agendamento não está ativo (cancelado, concluído, falta ou já terminou)'
       OR (SELECT price FROM public.appointments WHERE id = v_apt) <> 100 THEN
      RAISE EXCEPTION 'agendamento % deveria ser recusado sem mexer no preço: %', v_status, v_erro;
    END IF;
  END LOOP;
  IF (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 1000
     OR EXISTS (SELECT 1 FROM public.loyalty_redemptions WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'a recusa por agendamento inativo não pode debitar nem registrar';
  END IF;

  -- em andamento (começou e não terminou) e pendente: ainda valem
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_corte, now() - interval '10 minutes', now() + interval '20 minutes',
          100, 'pending') RETURNING id INTO v_apt;
  SET LOCAL session_replication_role = origin;
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, v_apt, NULL, NULL, 'intencao-ativo-01');
  IF r.o_redemption_id IS NULL OR (SELECT price FROM public.appointments WHERE id = v_apt) <> 90
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> 900 THEN
    RAISE EXCEPTION 'agendamento em andamento deveria resgatar e debitar uma vez: %', row_to_json(r);
  END IF;

  -- 3) snapshot gravado; a recompensa é editada e o replay devolve o snapshot
  IF (SELECT row(reward_kind, reward_discount_pct, reward_service_id)::text
        FROM public.loyalty_redemptions WHERE id = r.o_redemption_id)
     IS DISTINCT FROM row('discount', 10::numeric, NULL::uuid)::text THEN
    RAISE EXCEPTION 'o resgate deveria gravar o snapshot dos termos';
  END IF;
  UPDATE public.loyalty_rewards SET discount_pct = 50 WHERE id = v_desc;
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, v_apt, NULL, NULL, 'intencao-ativo-01');
  IF r2.o_redemption_id IS DISTINCT FROM r.o_redemption_id OR r2.o_discount_pct IS DISTINCT FROM 10
     OR r2.o_kind IS DISTINCT FROM 'discount' THEN
    RAISE EXCEPTION 'o replay pela chave deveria devolver o snapshot (10%%), não o atual: %', row_to_json(r2);
  END IF;

  -- 4) o agendamento é concluído depois: o replay (consumo único) ainda devolve
  --    (concluir pode creditar pontos de fidelidade: compara antes/depois do replay)
  UPDATE public.appointments SET status = 'completed' WHERE id = v_apt;
  v_pontos := (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli);
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, v_apt);
  IF r2.o_redemption_id IS DISTINCT FROM r.o_redemption_id OR r2.o_discount_pct IS DISTINCT FROM 10
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> v_pontos THEN
    RAISE EXCEPTION 'o replay de resgate já feito deveria valer com o agendamento concluído depois: %',
      row_to_json(r2);
  END IF;

  -- 2) brinde em agendamento de OUTRO serviço: recusa sem debitar nem trocar
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_corte, now() + interval '2 days', now() + interval '2 days 30 minutes',
          100, 'confirmed') RETURNING id INTO v_apt;
  SET LOCAL session_replication_role = origin;
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_brinde, v_apt);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'o brinde vale só para agendamento do serviço da recompensa'
     OR (SELECT row(service_id, price)::text FROM public.appointments WHERE id = v_apt)
          IS DISTINCT FROM row(v_corte, 100::numeric)::text
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> v_pontos THEN
    RAISE EXCEPTION 'brinde de outro serviço deveria ser recusado sem debitar nem trocar: %', v_erro;
  END IF;
  -- no MESMO serviço: zera o preço, mantém o serviço, grava o snapshot
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_barba, now() + interval '3 days', now() + interval '3 days 30 minutes',
          40, 'confirmed') RETURNING id INTO v_apt;
  SET LOCAL session_replication_role = origin;
  SELECT * INTO r FROM public.redeem_reward_safe(v_loja, v_cli, v_brinde, v_apt);
  IF r.o_redemption_id IS NULL
     OR (SELECT row(service_id, price)::text FROM public.appointments WHERE id = v_apt)
          IS DISTINCT FROM row(v_barba, 0::numeric)::text
     OR (SELECT reward_service_id FROM public.loyalty_redemptions WHERE id = r.o_redemption_id)
          IS DISTINCT FROM v_barba THEN
    RAISE EXCEPTION 'brinde do mesmo serviço deveria zerar o preço sem trocar o serviço: %', row_to_json(r);
  END IF;

  -- 2b) um 2º benefício no agendamento já zerado (outra recompensa do mesmo
  --     serviço): recusa sem debitar
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.loyalty_rewards (shop_id, name, kind, cost_points, service_id, min_tier, active)
  VALUES (v_loja, 'Barba grátis 2', 'service', 100, v_barba, 'bronze', true) RETURNING id INTO v_brinde2;
  SET LOCAL session_replication_role = origin;
  v_pontos := (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli);
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_brinde2, v_apt);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'o agendamento já não tem valor a descontar'
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> v_pontos THEN
    RAISE EXCEPTION 'um 2º benefício no agendamento já zerado deveria ser recusado sem debitar: %', v_erro;
  END IF;

  -- 2c) replay SEM chave depois de desativar a recompensa e o serviço do
  --     brinde: devolve o resgate (snapshot), sem debitar
  UPDATE public.loyalty_rewards SET active = false WHERE id = v_brinde;
  UPDATE public.services SET active = false WHERE id = v_barba;
  v_pontos := (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli);
  SELECT * INTO r2 FROM public.redeem_reward_safe(v_loja, v_cli, v_brinde, v_apt);
  IF r2.o_redemption_id IS DISTINCT FROM r.o_redemption_id OR r2.o_kind IS DISTINCT FROM 'service'
     OR r2.o_service_id IS DISTINCT FROM v_barba
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> v_pontos THEN
    RAISE EXCEPTION 'o replay sem chave deveria valer com recompensa e serviço desativados: %', row_to_json(r2);
  END IF;
  UPDATE public.loyalty_rewards SET active = true WHERE id = v_brinde;
  UPDATE public.services SET active = true WHERE id = v_barba;

  -- 3b) linha de resgate NÃO gravada pela RPC (antiga ou forjada): pela chave,
  --     recusa; no consumo único do mesmo agendamento e recompensa, falha
  --     FECHADA (sem debitar, sem aplicar, sem valer o forjado)
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.loyalty_redemptions (shop_id, client_id, reward_id, points_spent,
                                          cashback_spent_cents, applied_value_cents, idempotency_key)
  VALUES (v_loja, v_cli, v_desc, 0, 0, 0, 'intencao-legado-02') RETURNING id INTO v_legado;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at,
                                   ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_corte, now() + interval '4 days', now() + interval '4 days 30 minutes',
          100, 'confirmed') RETURNING id INTO v_apt;
  -- forjado: "já resgatado" com 0 pontos neste agendamento
  INSERT INTO public.loyalty_redemptions (shop_id, client_id, reward_id, appointment_id, points_spent,
                                          cashback_spent_cents, applied_value_cents,
                                          reward_kind, reward_discount_pct)
  VALUES (v_loja, v_cli, v_desc, v_apt, 0, 0, 0, 'discount', 90);
  SET LOCAL session_replication_role = origin;
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, NULL, NULL, NULL, 'intencao-legado-02');
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'chave de idempotência já usada em outro resgate' THEN
    RAISE EXCEPTION 'linha não gravada pela RPC não pode ser devolvida pela chave: %', v_erro;
  END IF;
  v_pontos := (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli);
  v_erro := NULL;
  BEGIN
    PERFORM * FROM public.redeem_reward_safe(v_loja, v_cli, v_desc, v_apt);
  EXCEPTION WHEN OTHERS THEN v_erro := SQLERRM;
  END;
  IF v_erro IS DISTINCT FROM 'já existe um resgate desta recompensa neste agendamento, registrado antes: confira antes de resgatar de novo'
     OR (SELECT points FROM public.loyalty_accounts WHERE shop_id = v_loja AND client_id = v_cli) <> v_pontos
     OR (SELECT price FROM public.appointments WHERE id = v_apt) <> 100
     OR (SELECT count(*) FROM public.loyalty_redemptions WHERE appointment_id = v_apt) <> 1 THEN
    RAISE EXCEPTION 'linha antiga/forjada no consumo único deveria falhar fechada, sem debitar: %', v_erro;
  END IF;

  -- 5) a equipe autenticada NÃO grava resgate direto (o replay confia na linha)
  IF has_table_privilege('authenticated', 'public.loyalty_redemptions', 'INSERT')
     OR has_table_privilege('authenticated', 'public.loyalty_redemptions', 'TRUNCATE')
     OR has_table_privilege('anon', 'public.loyalty_redemptions', 'SELECT')
     OR has_table_privilege('authenticated', 'public.loyalty_redemptions', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.loyalty_redemptions', 'DELETE')
     OR NOT has_table_privilege('authenticated', 'public.loyalty_redemptions', 'SELECT')
     OR EXISTS (SELECT 1 FROM pg_policies
                 WHERE schemaname = 'public' AND tablename = 'loyalty_redemptions'
                   AND cmd IN ('INSERT', 'UPDATE', 'DELETE')) THEN
    RAISE EXCEPTION 'authenticated não pode gravar loyalty_redemptions direto (só ler)';
  END IF;
  -- e por comportamento: a dona logada tenta forjar e adulterar
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_dona, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_erro := NULL;
  BEGIN
    INSERT INTO public.loyalty_redemptions (shop_id, client_id, reward_id, appointment_id,
                                            points_spent, cashback_spent_cents, applied_value_cents)
    VALUES (v_loja, v_cli, v_desc, v_apt, 0, 0, 0);
  EXCEPTION WHEN insufficient_privilege THEN v_erro := 'negado';
  END;
  IF v_erro IS DISTINCT FROM 'negado' THEN
    RESET ROLE;
    RAISE EXCEPTION 'a dona logada não pode inserir resgate direto';
  END IF;
  v_erro := NULL;
  BEGIN
    UPDATE public.loyalty_redemptions SET reward_discount_pct = 90 WHERE shop_id = v_loja;
  EXCEPTION WHEN insufficient_privilege THEN v_erro := 'negado';
  END;
  RESET ROLE;
  IF v_erro IS DISTINCT FROM 'negado' THEN
    RAISE EXCEPTION 'a dona logada não pode alterar o snapshot do resgate';
  END IF;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

  RAISE NOTICE 'resgate com agendamento ativo e snapshot OK';
END $$;

ROLLBACK;

-- Limpeza: nada do que a prova criou pode ter ficado (roda fora da transação).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE 'prova-resgate-ativo-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE slug LIKE 'prova-resgate-ativo-%') THEN
    RAISE EXCEPTION 'a prova do resgate com agendamento ativo deixou dados para trás';
  END IF;
END $$;
