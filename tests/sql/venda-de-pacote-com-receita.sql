-- A venda do pacote e a receita numa transação só (public.brizu_vender_pacote,
-- migração 20261124003157), no banco EM VIGOR, com dados criados na transação:
--   1) a DONA vende em PIX pelo preço do pacote: um pacote vendido e UMA receita
--      (categoria Pacotes, forma pix, quem vendeu = a dona, dia no fuso da loja,
--      com a sessão em qualquer fuso, ligada ao pacote), sem caixa;
--   2) a GERENTE vende: a receita entra com ela como autora (antes a política só
--      deixava a dona primária lançar e a receita da gerência sumia);
--   3) em DINHEIRO sem caixa aberto: recusa (caixa_fechado) e nada é gravado;
--   4) em DINHEIRO com caixa aberto: a receita entra na sessão e o esperado do
--      caixa (private.brizu_esperado_do_caixa) sobe exatamente o valor;
--   5) DOIS CLIQUES (o mesmo pedido): a segunda chamada devolve a mesma venda,
--      sem outro pacote nem outra receita; o mesmo pedido com outro pacote, outra
--      forma de pagamento ou outro valor recusa; se o preço do pacote mudou entre a
--      venda e a repetição, continua sendo a mesma venda;
--   6) CAIR NO MEIO: uma falha ao gravar a receita desfaz também o pacote;
--   7) preço zero: vende sem receita; validade 0 é "sem validade";
--   8) profissional e quem não é da loja: 42501 (a recepção está em recepcao-vende-pacote.sql); loja em modo leitura:
--      read_only; pacote de outra loja: pacote_indisponivel;
--   9) INSERT direto em client_packages pela sessão da gerente ou da dona (a API sem
--      a função): recusado, senão a venda sairia sem receita e sem caixa; nem o
--      servidor (service_role) tem o INSERT;
--  10) MAIS DE UMA FORMA (20261124003494): uma receita só, com a parte de cada forma; a gaveta sobe só o dinheiro, e
--      continua certa se o pacote for apagado; sem caixa aberto, soma errada ou forma inválida, nada é gravado; o mesmo
--      pedido com outra divisão recusa; uma forma só dentro da divisão é venda comum; a API não lê as partes.
--  11) CORRIGIR A FORMA: a gestão troca só a forma com o caixa da venda aberto, e a gaveta acompanha; repetir não registra
--      de novo; caixa fechado, outro dia, soma errada e caixa aberto depois da venda recusam; recepção, profissional e
--      gente de fora não veem nem corrigem; só dona e sócia leem quem corrigiu.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recep constant uuid := gen_random_uuid();
  v_prof_u constant uuid := gen_random_uuid();
  v_fora constant uuid := gen_random_uuid();
  v_tz constant text := 'America/Sao_Paulo';
  v_tz_sessao constant text := current_setting('TimeZone');
  v_fuso text;
  v_dias integer := 0;
  v_loja uuid; v_loja2 uuid; v_cli uuid; v_pkg uuid; v_pkg2 uuid; v_pkg_gratis uuid; v_caixa uuid;
  v_ped uuid;
  r record;
  r2 record;
  v_antes bigint;
  v_depois bigint;
  v_ok boolean;
  v_passos integer := 0;
  v_mal jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-venda-pacote-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_gerente, v_recep, v_prof_u, v_fora]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, marketplace_visible, plan_status,
                            bookings_enabled, city)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova venda pacote', 'prova-venda-pacote-' || replace(v_dona::text, '-', ''), v_tz,
          true, 'active', true, 'Prova')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, timezone, marketplace_visible, plan_status,
                            bookings_enabled, city)
  VALUES (ARRAY['barbearia'], v_fora, 'Prova venda pacote B', 'prova-venda-pacote-' || replace(v_fora::text, '-', ''), v_tz,
          true, 'active', true, 'Prova')
  RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_gerente, 'manager'), (v_loja, v_recep, 'reception'), (v_loja, v_prof_u, 'professional');
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Pacote', '11955556666')
    RETURNING id INTO v_cli;
  INSERT INTO public.service_packages (shop_id, name, total_sessions, price_cents, validity_days, active)
  VALUES (v_loja, 'Prova 4 cortes', 4, 20000, 90, true) RETURNING id INTO v_pkg;
  INSERT INTO public.service_packages (shop_id, name, total_sessions, price_cents, validity_days, active)
  VALUES (v_loja, 'Prova cortesia', 1, 0, 0, true) RETURNING id INTO v_pkg_gratis;
  INSERT INTO public.service_packages (shop_id, name, total_sessions, price_cents, active)
  VALUES (v_loja2, 'Prova outra loja', 4, 20000, true) RETURNING id INTO v_pkg2;
  SET LOCAL session_replication_role = origin;

  -- 1) a dona vende em PIX
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_dona)::text, true);
  v_ped := gen_random_uuid();
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', v_ped);
  IF NOT r.ok OR r.ja_vendido OR r.caixa_ligado OR r.finance_entry_id IS NULL THEN
    RAISE EXCEPTION '1) a venda da dona deveria gravar pacote e receita: %', row_to_json(r);
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM public.client_packages cp
        WHERE cp.id = r.client_package_id AND cp.shop_id = v_loja AND cp.client_id = v_cli
          AND cp.package_id = v_pkg AND cp.total_sessions = 4 AND cp.sessions_used = 0
          AND cp.price_paid_cents = 20000 AND cp.pedido_id = v_ped
          AND cp.expires_at BETWEEN now() + interval '89 days' AND now() + interval '91 days')
     OR NOT EXISTS (
       SELECT 1 FROM public.finance_entries fe
         JOIN public.finance_categories fc ON fc.id = fe.category_id
        WHERE fe.id = r.finance_entry_id AND fe.shop_id = v_loja AND fe.kind = 'income'
          AND fe.amount_cents = 20000 AND fe.payment_method = 'pix' AND fe.created_by = v_dona
          AND fe.client_package_id = r.client_package_id AND fe.cash_session_id IS NULL
          AND fe.entry_date = (statement_timestamp() AT TIME ZONE v_tz)::date
          AND fe.description = 'Venda de pacote: Prova 4 cortes'
          AND fc.shop_id = v_loja AND lower(fc.name) = 'pacotes' AND fc.kind = 'income') THEN
    RAISE EXCEPTION '1) pacote ou receita gravados errado: %', row_to_json(r);
  END IF;
  -- o dia é o do estabelecimento, não o da sessão nem o do banco: nos dois extremos do relógio, um sempre
  -- está em outro dia que o de São Paulo
  FOREACH v_fuso IN ARRAY ARRAY['Pacific/Kiritimati', 'Etc/GMT+12'] LOOP
    PERFORM set_config('TimeZone', v_fuso, true);
    IF CURRENT_DATE <> (statement_timestamp() AT TIME ZONE v_tz)::date THEN v_dias := v_dias + 1; END IF;
    SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', gen_random_uuid());
    IF NOT r.ok OR (SELECT entry_date FROM public.finance_entries WHERE id = r.finance_entry_id)
         IS DISTINCT FROM (statement_timestamp() AT TIME ZONE v_tz)::date THEN
      RAISE EXCEPTION '1) com a sessão em %, a receita saiu do dia do estabelecimento: %', v_fuso, row_to_json(r);
    END IF;
  END LOOP;
  PERFORM set_config('TimeZone', v_tz_sessao, true);
  IF v_dias < 1 THEN
    RAISE EXCEPTION '1) a prova do dia precisa de um fuso em que CURRENT_DATE difere do dia do estabelecimento';
  END IF;
  v_passos := v_passos + 1;

  -- 2) a gerente vende (cartão): a receita é dela
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_gerente)::text, true);
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'credit', gen_random_uuid(), 18000);
  IF NOT r.ok OR (SELECT created_by FROM public.finance_entries WHERE id = r.finance_entry_id) IS DISTINCT FROM v_gerente
     OR (SELECT amount_cents FROM public.finance_entries WHERE id = r.finance_entry_id) <> 18000
     OR (SELECT price_paid_cents FROM public.client_packages WHERE id = r.client_package_id) <> 18000 THEN
    RAISE EXCEPTION '2) a venda da gerente deveria lançar a receita com ela como autora: %', row_to_json(r);
  END IF;
  v_passos := v_passos + 1;

  -- 3) dinheiro sem caixa aberto: recusa, nada gravado
  SELECT count(*) INTO v_antes FROM public.client_packages WHERE shop_id = v_loja;
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'cash', gen_random_uuid());
  IF r.ok OR r.erro IS DISTINCT FROM 'caixa_fechado'
     OR (SELECT count(*) FROM public.client_packages WHERE shop_id = v_loja) <> v_antes THEN
    RAISE EXCEPTION '3) em dinheiro sem caixa aberto a venda não deveria sair: %', row_to_json(r);
  END IF;
  v_passos := v_passos + 1;

  -- 4) dinheiro com caixa aberto: entra na sessão e o esperado sobe o valor
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status)
  VALUES (v_loja, v_gerente, 1000, 'open') RETURNING id INTO v_caixa;
  v_antes := private.brizu_esperado_do_caixa(v_caixa);
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'cash', gen_random_uuid());
  v_depois := private.brizu_esperado_do_caixa(v_caixa);
  IF NOT r.ok OR NOT r.caixa_ligado
     OR (SELECT cash_session_id FROM public.finance_entries WHERE id = r.finance_entry_id) IS DISTINCT FROM v_caixa
     OR v_depois - v_antes <> 20000 THEN
    RAISE EXCEPTION '4) a venda em dinheiro deveria entrar no caixa aberto (esperado % -> %): %',
      v_antes, v_depois, row_to_json(r);
  END IF;
  v_passos := v_passos + 1;

  -- 5) dois cliques: o mesmo pedido devolve a mesma venda
  v_ped := gen_random_uuid();
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', v_ped);
  SELECT * INTO r2 FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', v_ped);
  IF NOT r2.ok OR NOT r2.ja_vendido OR r2.client_package_id IS DISTINCT FROM r.client_package_id
     OR r2.finance_entry_id IS DISTINCT FROM r.finance_entry_id
     OR (SELECT count(*) FROM public.client_packages WHERE shop_id = v_loja AND pedido_id = v_ped) <> 1
     OR (SELECT count(*) FROM public.finance_entries WHERE client_package_id = r.client_package_id) <> 1 THEN
    RAISE EXCEPTION '5) o segundo clique não deveria vender de novo: % / %', row_to_json(r), row_to_json(r2);
  END IF;
  SELECT * INTO r2 FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg_gratis, 'pix', v_ped);
  IF r2.ok OR r2.erro IS DISTINCT FROM 'pedido_de_outra_venda' THEN
    RAISE EXCEPTION '5) o mesmo pedido com outro pacote deveria recusar: %', row_to_json(r2);
  END IF;
  SELECT * INTO r2 FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'credit', v_ped);
  IF r2.ok OR r2.erro IS DISTINCT FROM 'pedido_de_outra_venda' THEN
    RAISE EXCEPTION '5) o mesmo pedido com outra forma de pagamento deveria recusar: %', row_to_json(r2);
  END IF;
  SELECT * INTO r2 FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', v_ped, 15000);
  IF r2.ok OR r2.erro IS DISTINCT FROM 'pedido_de_outra_venda' THEN
    RAISE EXCEPTION '5) o mesmo pedido com outro valor deveria recusar: %', row_to_json(r2);
  END IF;
  SELECT * INTO r2 FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', v_ped, 20000);
  IF NOT r2.ok OR NOT r2.ja_vendido OR r2.client_package_id IS DISTINCT FROM r.client_package_id THEN
    RAISE EXCEPTION '5) o mesmo pedido com o valor do pacote escrito deveria ser a mesma venda: %', row_to_json(r2);
  END IF;
  -- a resposta se perdeu e o preço do pacote mudou antes da repetição: a mesma venda, pelo preço dela
  UPDATE public.service_packages SET price_cents = 25000 WHERE id = v_pkg;
  SELECT * INTO r2 FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', v_ped);
  IF NOT r2.ok OR NOT r2.ja_vendido OR r2.client_package_id IS DISTINCT FROM r.client_package_id
     OR (SELECT price_paid_cents FROM public.client_packages WHERE id = r.client_package_id) <> 20000 THEN
    RAISE EXCEPTION '5) a repetição depois de mudar o preço deveria ser a mesma venda: %', row_to_json(r2);
  END IF;
  UPDATE public.service_packages SET price_cents = 20000 WHERE id = v_pkg;
  -- a trava única também segura sem a função (outra sessão gravando o mesmo pedido)
  BEGIN
    INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, pedido_id)
    VALUES (v_loja, v_cli, v_pkg, 4, v_ped);
    RAISE EXCEPTION '5) o índice deveria recusar o mesmo pedido duas vezes';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  v_passos := v_passos + 1;

  -- 6) cair no meio: falha ao gravar a receita desfaz o pacote também
  SELECT count(*) INTO v_antes FROM public.client_packages WHERE shop_id = v_loja;
  BEGIN
    CREATE FUNCTION pg_temp.prova_falha_na_receita() RETURNS trigger LANGUAGE plpgsql AS
      $f$ BEGIN RAISE EXCEPTION 'prova: queda ao gravar a receita' USING ERRCODE = 'P0001'; END $f$;
    CREATE TRIGGER prova_falha_na_receita BEFORE INSERT ON public.finance_entries
      FOR EACH ROW EXECUTE FUNCTION pg_temp.prova_falha_na_receita();
    PERFORM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', gen_random_uuid());
    RAISE EXCEPTION 'prova_meio:vendeu';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'prova: queda ao gravar a receita' THEN
      RAISE EXCEPTION '6) a queda na receita deveria abortar a venda (veio: %)', SQLERRM;
    END IF;
  END;
  IF (SELECT count(*) FROM public.client_packages WHERE shop_id = v_loja) <> v_antes
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'prova_falha_na_receita') THEN
    RAISE EXCEPTION '6) a venda que caiu no meio não deveria deixar pacote sem receita';
  END IF;
  v_passos := v_passos + 1;

  -- 7) preço zero: vende sem receita
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg_gratis, 'other', gen_random_uuid());
  IF NOT r.ok OR r.finance_entry_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.finance_entries WHERE client_package_id = r.client_package_id) THEN
    RAISE EXCEPTION '7) o pacote de preço zero não deveria lançar receita: %', row_to_json(r);
  END IF;
  IF (SELECT expires_at FROM public.client_packages WHERE id = r.client_package_id) IS NOT NULL THEN
    RAISE EXCEPTION '7) validade 0 é sem validade: o pacote não pode nascer vencido';
  END IF;
  v_passos := v_passos + 1;

  -- 8) quem não é da gestão nem da recepção não vende; loja em leitura; pacote de outra loja
  FOREACH v_ped IN ARRAY ARRAY[v_prof_u, v_fora] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_ped)::text, true);
    v_ok := false;
    BEGIN
      PERFORM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', gen_random_uuid());
    EXCEPTION WHEN insufficient_privilege THEN v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION '8) % não deveria vender pacote', v_ped;
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  v_ok := false;
  BEGIN
    PERFORM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', gen_random_uuid());
  EXCEPTION WHEN insufficient_privilege THEN v_ok := true;
  END;
  IF NOT v_ok OR has_function_privilege('anon', 'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION '8) só authenticated executa a venda, e sem papel da loja recusa';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_dona)::text, true);
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg2, 'pix', gen_random_uuid());
  IF r.ok OR r.erro IS DISTINCT FROM 'pacote_indisponivel' THEN
    RAISE EXCEPTION '8) pacote de outra loja deveria recusar: %', row_to_json(r);
  END IF;
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'boleto', gen_random_uuid());
  IF r.ok OR r.erro IS DISTINCT FROM 'forma_de_pagamento_invalida' THEN
    RAISE EXCEPTION '8) forma de pagamento desconhecida deveria recusar: %', row_to_json(r);
  END IF;
  BEGIN
    EXECUTE format($q$CREATE OR REPLACE FUNCTION public.dz23_can_write(_shop_id uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog'
      AS $b$ SELECT _shop_id IS DISTINCT FROM %L::uuid $b$ $q$, v_loja);
    SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', gen_random_uuid());
    RAISE EXCEPTION 'prova_leitura:%', coalesce(r.erro, 'vendeu');
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'prova_leitura:read_only' THEN
      RAISE EXCEPTION '8) loja em modo leitura não deveria vender (veio: %)', SQLERRM;
    END IF;
  END;
  v_passos := v_passos + 1;

  -- 9) por fora da função ninguém vende, nem a gestão nem o servidor
  IF has_any_column_privilege('service_role', 'public.client_packages', 'INSERT') THEN
    RAISE EXCEPTION '9) service_role ainda grava venda sem receita';
  END IF;
  FOREACH v_ped IN ARRAY ARRAY[v_gerente, v_dona] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_ped)::text, true);
    v_ok := false;
    BEGIN
      SET LOCAL ROLE authenticated;
      INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, price_paid_cents)
      VALUES (v_loja, v_cli, v_pkg, 4, 20000);
    EXCEPTION WHEN insufficient_privilege THEN v_ok := true;
    END;
    RESET ROLE;
    IF NOT v_ok THEN
      RAISE EXCEPTION '9) % vendeu por INSERT direto, sem receita', v_ped;
    END IF;
  END LOOP;
  v_passos := v_passos + 1;

  -- 10) mais de uma forma
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_gerente)::text, true);
  v_antes := private.brizu_esperado_do_caixa(v_caixa);
  v_ped := gen_random_uuid();
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, NULL, v_ped, 20000, '{"cash": 5000, "pix": 15000}');
  IF NOT r.ok OR NOT r.caixa_ligado
     OR (SELECT count(*) FROM public.finance_entries WHERE client_package_id = r.client_package_id) <> 1
     OR (SELECT payment_method || ' ' || amount_cents FROM public.finance_entries WHERE id = r.finance_entry_id) IS DISTINCT FROM 'varias 20000'
     OR (SELECT string_agg(p.forma || ' ' || p.valor_cents, ',' ORDER BY p.forma) FROM private.brizu_formas_do_pacote p
          WHERE p.receita_id = r.finance_entry_id AND p.shop_id = v_loja) IS DISTINCT FROM 'cash 5000,pix 15000' THEN
    RAISE EXCEPTION '10) a venda com duas formas deveria gravar uma receita e as duas partes: %', row_to_json(r);
  END IF;
  IF private.brizu_esperado_do_caixa(v_caixa) - v_antes <> 5000 THEN
    RAISE EXCEPTION '10) a gaveta deveria subir 5000, subiu %', private.brizu_esperado_do_caixa(v_caixa) - v_antes;
  END IF;
  SELECT * INTO r2 FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, NULL, v_ped, NULL, '{"pix": 15000, "cash": 5000}');
  IF NOT r2.ok OR NOT r2.ja_vendido OR r2.client_package_id IS DISTINCT FROM r.client_package_id THEN
    RAISE EXCEPTION '10) repetir a mesma divisão deveria devolver a mesma venda: %', row_to_json(r2);
  END IF;
  FOREACH v_mal IN ARRAY ARRAY['{"pix": 5000, "cash": 15000}', '{"pix": 15000, "credit": 5000}', '{"pix": 20000}', '{"pix": 15000, "cash": 4000}']::jsonb[] LOOP
    SELECT * INTO r2 FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, NULL, v_ped, NULL, v_mal);
    IF r2.ok OR r2.erro IS DISTINCT FROM 'pedido_de_outra_venda' THEN
      RAISE EXCEPTION '10) o mesmo pedido com % deveria recusar: %', v_mal, row_to_json(r2);
    END IF;
  END LOOP;
  SELECT * INTO r2 FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', v_ped);
  IF r2.ok OR r2.erro IS DISTINCT FROM 'pedido_de_outra_venda' THEN
    RAISE EXCEPTION '10) o mesmo pedido com uma forma só deveria recusar: %', row_to_json(r2);
  END IF;
  -- o pacote apagado não tira o dinheiro da conta do caixa
  SET LOCAL session_replication_role = replica;
  UPDATE public.finance_entries SET client_package_id = NULL WHERE id = r.finance_entry_id;
  DELETE FROM public.client_packages WHERE id = r.client_package_id;
  SET LOCAL session_replication_role = origin;
  IF private.brizu_esperado_do_caixa(v_caixa) - v_antes <> 5000 THEN
    RAISE EXCEPTION '10) sem o pacote, a gaveta mudou para %', private.brizu_esperado_do_caixa(v_caixa) - v_antes;
  END IF;

  SELECT count(*) INTO v_antes FROM public.client_packages WHERE shop_id = v_loja;
  FOREACH v_mal IN ARRAY ARRAY['{"cash": 5000, "pix": 14999}', '{"cash": 5000, "pix": 15001}', '{"pix": 19999}']::jsonb[] LOOP
    SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, NULL, gen_random_uuid(), NULL, v_mal);
    IF r.ok OR r.erro IS DISTINCT FROM 'formas_nao_somam' THEN
      RAISE EXCEPTION '10) % não soma 20000 e deveria recusar: %', v_mal, row_to_json(r);
    END IF;
  END LOOP;
  FOREACH v_mal IN ARRAY ARRAY['{}', '[]', 'null', '{"boleto": 20000}', '{"vale": 20000}', '{"pix": 20001, "cash": -1}', '{"pix": 19999.5, "cash": 0.5}',
                               '{"pix": "20000"}', '{"pix": 20000, "cash": 0}', '{"pix": 20000, "cash": null}']::jsonb[] LOOP
    SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, NULL, gen_random_uuid(), NULL, v_mal);
    IF r.ok OR r.erro IS DISTINCT FROM 'forma_de_pagamento_invalida' THEN
      RAISE EXCEPTION '10) % deveria ser forma inválida: %', v_mal, row_to_json(r);
    END IF;
  END LOOP;
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', gen_random_uuid(), NULL, '{"cash": 5000, "pix": 15000}');
  IF r.ok OR r.erro IS DISTINCT FROM 'forma_de_pagamento_invalida' THEN
    RAISE EXCEPTION '10) uma forma e a divisão juntas deveriam recusar: %', row_to_json(r);
  END IF;
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg_gratis, NULL, gen_random_uuid(), NULL, '{"pix": 100}');
  IF r.ok OR r.erro IS DISTINCT FROM 'formas_nao_somam' THEN
    RAISE EXCEPTION '10) pacote de preço zero não aceita formas com valor: %', row_to_json(r);
  END IF;
  UPDATE public.cash_register_sessions SET status = 'closed', closed_at = now() WHERE id = v_caixa;
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, NULL, gen_random_uuid(), NULL, '{"cash": 1, "pix": 19999}');
  IF r.ok OR r.erro IS DISTINCT FROM 'caixa_fechado' THEN
    RAISE EXCEPTION '10) com parte em dinheiro e sem caixa aberto a venda não deveria sair: %', row_to_json(r);
  END IF;
  IF (SELECT count(*) FROM public.client_packages WHERE shop_id = v_loja) <> v_antes THEN
    RAISE EXCEPTION '10) uma das recusas gravou pacote';
  END IF;
  -- sem dinheiro no meio, não precisa de caixa
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, NULL, gen_random_uuid(), 18000, '{"credit": 8000, "pix": 10000}');
  IF NOT r.ok OR r.caixa_ligado THEN
    RAISE EXCEPTION '10) crédito e PIX deveriam vender sem caixa: %', row_to_json(r);
  END IF;
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, NULL, gen_random_uuid(), NULL, '{"debit": 20000}');
  IF NOT r.ok OR (SELECT payment_method FROM public.finance_entries WHERE id = r.finance_entry_id) IS DISTINCT FROM 'debit'
     OR EXISTS (SELECT 1 FROM private.brizu_formas_do_pacote WHERE receita_id = r.finance_entry_id) THEN
    RAISE EXCEPTION '10) uma forma só é venda comum, sem partes: %', row_to_json(r);
  END IF;
  -- a recepção divide a venda, mas só pelo preço do catálogo que a tela mostrou (003475)
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_recep)::text, true);
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, NULL, gen_random_uuid(), 18000, '{"credit": 8000, "pix": 10000}');
  IF r.ok IS NOT FALSE OR r.erro IS DISTINCT FROM 'preco_so_da_gestao' THEN
    RAISE EXCEPTION '10) a recepção vendeu dividido por outro preço: %', row_to_json(r);
  END IF;
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, NULL, gen_random_uuid(), 20000, '{"credit": 5000, "pix": 15000}');
  IF r.ok IS NOT TRUE THEN
    RAISE EXCEPTION '10) a recepção não vendeu dividido pelo preço do catálogo: %', row_to_json(r);
  END IF;
  -- os outros não vendem, e a API não alcança as partes
  FOREACH v_ped IN ARRAY ARRAY[v_prof_u, v_fora] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_ped)::text, true);
    v_ok := false;
    BEGIN
      PERFORM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, NULL, gen_random_uuid(), NULL, '{"credit": 5000, "pix": 15000}');
    EXCEPTION WHEN insufficient_privilege THEN v_ok := true;
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION '10) % não deveria vender pacote dividido', v_ped;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS papel
              WHERE has_table_privilege(papel, 'private.brizu_formas_do_pacote', 'SELECT, INSERT, UPDATE, DELETE')
                 OR has_table_privilege(papel, 'private.brizu_correcoes_do_pacote', 'SELECT, INSERT, UPDATE, DELETE')
                 OR has_function_privilege(papel, 'private.brizu_pacotes_na_gaveta(uuid)', 'EXECUTE')) THEN
    RAISE EXCEPTION '10) a API alcança as formas do pacote';
  END IF;
  v_passos := v_passos + 1;

  -- 11) corrigir a forma
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_gerente)::text, true);
  -- vendido em PIX às 10h, com o caixa aberto às 9h
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status, opened_at)
  VALUES (v_loja, v_gerente, 1000, 'open', now() - interval '1 minute') RETURNING id INTO v_caixa;
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', gen_random_uuid());
  v_antes := private.brizu_esperado_do_caixa(v_caixa);
  v_mal := public.brizu_corrigir_formas_do_pacote(r.client_package_id, '{"cash": 5000, "pix": 15000}');
  IF v_mal IS DISTINCT FROM '{"ok": true, "repetida": false}' OR private.brizu_esperado_do_caixa(v_caixa) - v_antes <> 5000 THEN
    RAISE EXCEPTION '11) corrigir para dinheiro e PIX deveria subir a gaveta 5000: %, %', v_mal, private.brizu_esperado_do_caixa(v_caixa) - v_antes;
  END IF;
  v_mal := public.brizu_corrigir_formas_do_pacote(r.client_package_id, '{"pix": 15000, "cash": 5000}');
  IF v_mal IS DISTINCT FROM '{"ok": true, "repetida": true}'
     OR (SELECT count(*) FROM private.brizu_correcoes_do_pacote WHERE receita_id = r.finance_entry_id) <> 1 THEN
    RAISE EXCEPTION '11) repetir a correção não deveria registrar de novo: %', v_mal;
  END IF;
  v_mal := public.brizu_pagamento_do_pacote(r.client_package_id);
  IF v_mal -> 'formas' IS DISTINCT FROM '[{"forma": "cash", "valor_cents": 5000}, {"forma": "pix", "valor_cents": 15000}]'
     OR v_mal ->> 'nao_corrige' IS NOT NULL OR v_mal -> 'correcoes' IS DISTINCT FROM '[]' THEN
    RAISE EXCEPTION '11) a gerente deveria ver as formas, e não as correções: %', v_mal;
  END IF;
  IF public.brizu_corrigir_formas_do_pacote(r.client_package_id, '{"cash": 5000}') ->> 'code' IS DISTINCT FROM 'SOMA_DIFERENTE'
     OR public.brizu_corrigir_formas_do_pacote(r.client_package_id, '{"vale": 20000}') ->> 'code' IS DISTINCT FROM 'FORMA_INVALIDA' THEN
    RAISE EXCEPTION '11) soma errada ou forma inválida não deveria corrigir';
  END IF;
  v_mal := public.brizu_corrigir_formas_do_pacote(r.client_package_id, '{"credit": 20000}');
  IF v_mal IS DISTINCT FROM '{"ok": true, "repetida": false}' OR private.brizu_esperado_do_caixa(v_caixa) <> v_antes
     OR EXISTS (SELECT 1 FROM private.brizu_formas_do_pacote WHERE receita_id = r.finance_entry_id)
     OR (SELECT payment_method || ' ' || amount_cents FROM public.finance_entries WHERE id = r.finance_entry_id) IS DISTINCT FROM 'credit 20000' THEN
    RAISE EXCEPTION '11) voltar para uma forma só deveria tirar as partes e o dinheiro da gaveta: %', v_mal;
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_dona)::text, true);
  IF jsonb_array_length(public.brizu_pagamento_do_pacote(r.client_package_id) -> 'correcoes') <> 2 THEN
    RAISE EXCEPTION '11) a dona deveria ver as duas correções';
  END IF;
  FOREACH v_ped IN ARRAY ARRAY[v_recep, v_prof_u, v_fora] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_ped)::text, true);
    FOR v_fuso IN SELECT unnest(ARRAY['SELECT public.brizu_pagamento_do_pacote($1)', 'SELECT public.brizu_corrigir_formas_do_pacote($1, ''{"pix": 20000}'')']) LOOP
      v_ok := false;
      BEGIN
        EXECUTE v_fuso USING r.client_package_id;
      EXCEPTION WHEN insufficient_privilege THEN v_ok := true;
      END;
      IF NOT v_ok THEN RAISE EXCEPTION '11) % alcançou %', v_ped, v_fuso; END IF;
    END LOOP;
  END LOOP;
  -- suspenso não corrige
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_dona)::text, true);
  BEGIN
    CREATE OR REPLACE FUNCTION private.brizu_pode_encerrar(_shop_id uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog' AS $b$ SELECT false $b$;
    PERFORM public.brizu_corrigir_formas_do_pacote(r.client_package_id, '{"pix": 20000}');
    RAISE EXCEPTION 'prova_suspenso:corrigiu';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'shop_is_read_only' THEN RAISE; END IF;
  END;
  -- o caixa da venda fechou: a forma não muda mais, nem com outro caixa aberto
  UPDATE public.cash_register_sessions SET status = 'closed', closed_at = now() WHERE id = v_caixa;
  IF public.brizu_corrigir_formas_do_pacote(r.client_package_id, '{"pix": 20000}') ->> 'code' IS DISTINCT FROM 'CAIXA_FECHADO' THEN
    RAISE EXCEPTION '11) com o caixa da venda fechado não deveria corrigir';
  END IF;
  -- vendido sem caixa; o caixa abriu depois: dinheiro não entra nele, mas trocar entre as outras formas pode
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg, 'pix', gen_random_uuid());
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status, opened_at)
  VALUES (v_loja, v_gerente, 1000, 'open', now() + interval '1 minute') RETURNING id INTO v_caixa;
  IF public.brizu_corrigir_formas_do_pacote(r.client_package_id, '{"cash": 20000}') ->> 'code' IS DISTINCT FROM 'SEM_CAIXA_DA_VENDA'
     OR public.brizu_corrigir_formas_do_pacote(r.client_package_id, '{"debit": 20000}') ->> 'ok' IS DISTINCT FROM 'true'
     OR private.brizu_esperado_do_caixa(v_caixa) <> 1000 THEN
    RAISE EXCEPTION '11) o caixa aberto depois da venda não deveria receber o dinheiro dela';
  END IF;
  UPDATE public.finance_entries SET entry_date = entry_date - 1 WHERE id = r.finance_entry_id;
  IF public.brizu_corrigir_formas_do_pacote(r.client_package_id, '{"pix": 20000}') ->> 'code' IS DISTINCT FROM 'OUTRO_DIA' THEN
    RAISE EXCEPTION '11) no dia seguinte não deveria corrigir';
  END IF;
  SELECT * INTO r FROM public.brizu_vender_pacote(v_loja, v_cli, v_pkg_gratis, 'other', gen_random_uuid());
  IF public.brizu_corrigir_formas_do_pacote(r.client_package_id, '{"pix": 100}') ->> 'code' IS DISTINCT FROM 'SEM_RECEITA'
     OR public.brizu_pagamento_do_pacote(r.client_package_id) ->> 'nao_corrige' IS DISTINCT FROM 'SEM_RECEITA' THEN
    RAISE EXCEPTION '11) pacote sem cobrança não tem forma a corrigir';
  END IF;
  v_passos := v_passos + 1;

  IF v_passos < 11 THEN
    RAISE EXCEPTION 'só % de 11 passos rodaram', v_passos;
  END IF;
  RAISE NOTICE 'ok: venda de pacote com receita (% passos)', v_passos;
END
$$;

ROLLBACK;
