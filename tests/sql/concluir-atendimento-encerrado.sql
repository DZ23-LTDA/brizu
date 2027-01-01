-- Concluir um atendimento que já está encerrado (cancelado ou falta) é recusado NO BANCO,
-- não só escondido na tela: complete_appointment_with_consumption (que dá baixa de insumo e
-- alimenta receita, comissão e fidelidade) levanta invalid_appointment_state e não grava
-- nada; o atendimento em aberto conclui normalmente; e só o servidor (service_role) a executa.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid();
  v_loja uuid; v_prof uuid; v_serv uuid; v_cli uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dona, 'prova-concluir-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova concluir', 'prova-concluir-' || replace(v_dona::text, '-', ''), 'active', now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'P', true) RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 50, 30) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'C', '11955557001') RETURNING id INTO v_cli;
  INSERT INTO ids VALUES ('dona', v_dona);
  -- o serviço consome um produto: se a recusa deixasse passar, haveria baixa de insumo
  INSERT INTO public.products (shop_id, name, stock_qty) VALUES (v_loja, 'Gel', 10) RETURNING id INTO v_cli;
  INSERT INTO public.service_consumption_templates (shop_id, service_id, product_id, expected_quantity)
  VALUES (v_loja, v_serv, v_cli, 1);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_prof, v_serv, v_cli, now() + interval '3 days', now() + interval '3 days 30 minutes', 'canceled', 50)
  RETURNING id INTO v_cli; INSERT INTO ids VALUES ('cancelado', v_cli);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT v_loja, v_prof, v_serv, c.id, now() + interval '4 days', now() + interval '4 days 30 minutes', 'no_show', 50
    FROM public.clients c WHERE c.shop_id = v_loja
  RETURNING id INTO v_cli; INSERT INTO ids VALUES ('faltou', v_cli);
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT v_loja, v_prof, v_serv, c.id, now() + interval '5 days', now() + interval '5 days 30 minutes', 'confirmed', 50
    FROM public.clients c WHERE c.shop_id = v_loja
  RETURNING id INTO v_cli; INSERT INTO ids VALUES ('confirmado', v_cli);
END $$;

-- 1. ACL: só o servidor executa
SELECT pg_temp.confere(
  has_function_privilege('service_role', 'public.complete_appointment_with_consumption(uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.complete_appointment_with_consumption(uuid,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.complete_appointment_with_consumption(uuid,uuid)', 'EXECUTE'),
  'só o service_role executa a função de concluir');

-- 2. cancelado e falta: recusados, nada gravado
DO $$
DECLARE
  n text; r text; v_status text; v_antes bigint; v_depois bigint;
BEGIN
  FOREACH n IN ARRAY ARRAY['cancelado', 'faltou'] LOOP
    r := 'ok';
    SELECT (SELECT count(*) FROM public.actual_consumptions) + (SELECT count(*) FROM public.stock_movements)
      INTO v_antes;
    BEGIN
      PERFORM public.complete_appointment_with_consumption(
        (SELECT id FROM ids WHERE nome = n), (SELECT id FROM ids WHERE nome = 'dona'));
    EXCEPTION WHEN OTHERS THEN
      r := SQLERRM;
    END;
    IF r <> 'invalid_appointment_state' THEN
      RAISE EXCEPTION 'FALHOU: concluir % devia recusar com invalid_appointment_state, deu %', n, r;
    END IF;
    SELECT a.status::text INTO v_status FROM public.appointments a WHERE a.id = (SELECT id FROM ids WHERE nome = n);
    IF v_status IS DISTINCT FROM (CASE n WHEN 'cancelado' THEN 'canceled' ELSE 'no_show' END) THEN
      RAISE EXCEPTION 'FALHOU: o atendimento % mudou de situação (%)', n, v_status;
    END IF;
    IF EXISTS (SELECT 1 FROM public.appointment_consumption_runs c WHERE c.appointment_id = (SELECT id FROM ids WHERE nome = n)) THEN
      RAISE EXCEPTION 'FALHOU: o atendimento % deixou registro de consumo', n;
    END IF;
    -- nem consumo real nem movimento de estoque (a baixa de insumo)
    SELECT (SELECT count(*) FROM public.actual_consumptions) + (SELECT count(*) FROM public.stock_movements)
      INTO v_depois;
    IF v_depois <> v_antes THEN
      RAISE EXCEPTION 'FALHOU: concluir % gravou consumo ou movimento de estoque', n;
    END IF;
  END LOOP;
END $$;

-- 3. em aberto: conclui, e repetir é idempotente
SELECT pg_temp.confere(
  (SELECT NOT idempotent_hit FROM public.complete_appointment_with_consumption(
      (SELECT id FROM ids WHERE nome = 'confirmado'), (SELECT id FROM ids WHERE nome = 'dona'))),
  'o atendimento confirmado conclui');
-- e o confirmado, com o modelo de consumo, dá a baixa do insumo (a prova de que o modelo vale)
SELECT pg_temp.confere((SELECT count(*) FROM public.actual_consumptions) >= 1,
  'o atendimento confirmado registra o consumo do insumo');
SELECT pg_temp.confere(
  (SELECT idempotent_hit FROM public.complete_appointment_with_consumption(
      (SELECT id FROM ids WHERE nome = 'confirmado'), (SELECT id FROM ids WHERE nome = 'dona'))),
  'concluir de novo é idempotente');

ROLLBACK;
