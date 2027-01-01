-- Mais de uma forma de pagamento na comanda (migração 20261124003465), pela API de verdade (roda como supabase_admin; ver
-- scripts/test-db-local.mjs).
--   uma receita só, com as partes guardadas; a gaveta e o relatório somam cada forma; soma diferente não fecha nem gasta cupom;
--   corrigir só a forma: quem fecha comanda, com registro, até o caixa da venda fechar;
--   devolver mais do que entrou por uma forma pede confirmação.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

-- a sessão também vira a da API (authenticator): dz23_can_write olha session_user
CREATE FUNCTION pg_temp.como(_quem text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_msg text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU: %: esperado %, veio %', _msg, _esperado, coalesce(_veio, 'nulo');
  END IF;
END $f$;
-- roda uma consulta de um valor só em nome de alguém; o erro volta como SQLSTATE:mensagem
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  BEGIN
    IF _quem IS NOT NULL THEN PERFORM pg_temp.como(_quem); END IF;
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := SQLSTATE || ':' || SQLERRM;
  END;
  RESET SESSION AUTHORIZATION;
  RESET ROLE;
  RETURN v;
END $f$;
-- receita e devoluções da comanda no livro: tipo valor forma, no caixa, hoje
CREATE FUNCTION pg_temp.livro(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(string_agg(f.kind || ' ' || f.amount_cents || ' ' || f.payment_method || CASE WHEN f.cash_session_id IS NOT NULL THEN ' caixa' ELSE '' END
           || CASE WHEN f.entry_date = private.brizu_dia_da_loja(f.shop_id, now()) THEN ' hoje' ELSE '' END, ',' ORDER BY f.kind DESC, f.amount_cents, f.payment_method), 'nada')
    FROM public.finance_entries AS f
   WHERE f.comanda_id = pg_temp.id('c:' || _nome)
      OR f.devolve_receita_id IN (SELECT r.id FROM public.finance_entries AS r WHERE r.comanda_id = pg_temp.id('c:' || _nome))
$f$;
CREATE FUNCTION pg_temp.gaveta() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT private.brizu_esperado_do_caixa(s.id)::text FROM public.cash_register_sessions AS s WHERE s.shop_id = pg_temp.id('loja') AND s.status = 'open'
$f$;

DO $$
DECLARE v_loja uuid; v_loja2 uuid; q text; v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'dona2'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(q), 'prova-formas-' || pg_temp.id(q) || '@teste.invalid', now());
    INSERT INTO public.profiles (id, full_name) VALUES (pg_temp.id(q), 'Prova ' || q) ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  END LOOP;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (pg_temp.id('dona'), 'Prova Formas', 'prova-formas-' || replace(pg_temp.id('dona')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}') RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (pg_temp.id('dona2'), 'Prova Formas 2', 'prova-formas-' || replace(pg_temp.id('dona2')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}') RETURNING id INTO v_loja2;
  INSERT INTO ids VALUES ('loja', v_loja), ('loja2', v_loja2);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'), (v_loja, pg_temp.id('gerente'), 'manager'),
         (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('profissional'), 'professional'), (v_loja2, pg_temp.id('dona2'), 'owner') ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Prova', '61900000061') RETURNING id INTO v; INSERT INTO ids VALUES ('cliente', v);
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Prova Prof') RETURNING id INTO v; INSERT INTO ids VALUES ('prof', v);
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte Prova', 50, 30) RETURNING id INTO v; INSERT INTO ids VALUES ('serv', v);
END $$;
-- abre o caixa pela função da tela, se ela existir (003372), ou direto
CREATE FUNCTION pg_temp.abre_caixa() RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status) VALUES (pg_temp.id('loja'), pg_temp.id('dona'), 10000, 'open') RETURNING id
$f$;
CREATE FUNCTION pg_temp.fecha_caixa() RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta('dona', format('SELECT ok || '':'' || expected_cents FROM public.dz23_close_cash_session(%L, 0)',
    (SELECT s.id FROM public.cash_register_sessions AS s WHERE s.shop_id = pg_temp.id('loja') AND s.status = 'open')))
$f$;

-- fecha a comanda com várias formas, do jeito que a tela manda
CREATE FUNCTION pg_temp.fecha(_quem text, _nome text, _formas jsonb, _desconto integer DEFAULT 0, _online integer DEFAULT 0, _cupom text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT r.ok || '':'' || r.total_cents || coalesce('':'' || r.reason, '''') FROM public.dz23_close_comanda(%L, %L, NULL, %L, %L, NULL, %L, %L) AS r',
    pg_temp.id('loja'), pg_temp.id('c:' || _nome), _desconto, _cupom, nullif(_online, 0), _formas))
$f$;
CREATE FUNCTION pg_temp.corrige(_quem text, _nome text, _formas jsonb) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT coalesce(r->>''code'', ''ok'') || coalesce('':'' || (r->>''falta_cents''), '''') || CASE WHEN (r->>''repetida'')::boolean THEN '':repetida'' ELSE '''' END
    FROM public.brizu_corrigir_formas(%L, %L) AS r', pg_temp.id('c:' || _nome), _formas))
$f$;
CREATE FUNCTION pg_temp.devolve(_quem text, _nome text, _valor integer, _forma text, _ciente boolean DEFAULT false) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT coalesce(r->>''code'', ''ok'') || coalesce('':'' || (r->>''resta_cents''), '''')
    FROM public.brizu_devolver_no_balcao(%L, %L, %L, ''prova'', gen_random_uuid(), %L) AS r', pg_temp.id('c:' || _nome), _valor, _forma, _ciente))
$f$;
-- forma valor/resta, por que não corrige, quantas correções
CREATE FUNCTION pg_temp.ve(_quem text, _nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT coalesce((SELECT string_agg((f->>''forma'') || '' '' || (f->>''valor_cents'') || ''/'' || coalesce(f->>''resta_cents'', ''-''), '','' ORDER BY n)
      FROM jsonb_array_elements(r->''formas'') WITH ORDINALITY AS e(f, n)), ''nada'') || '':'' || coalesce(r->>''nao_corrige'', ''pode'') || '':''
      || CASE WHEN jsonb_typeof(r->''correcoes'') = ''array'' THEN jsonb_array_length(r->''correcoes'')::text ELSE ''-'' END
    FROM public.brizu_devolucoes_da_comanda(%L) AS r', pg_temp.id('c:' || _nome)))
$f$;
-- a comanda aberta com itens; as funções da prova fecham
CREATE FUNCTION pg_temp.abre(_nome text, _itens text, _online integer DEFAULT 0) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_com uuid; v_ag uuid; i text;
BEGIN
  IF _online > 0 THEN
    INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
    VALUES (pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('prof'), pg_temp.id('serv'), now() + (SELECT count(*) FROM ids) * interval '1 hour',
            now() + (SELECT count(*) FROM ids) * interval '1 hour' + interval '30 minutes', 50, 'confirmed') RETURNING id INTO v_ag;
    INSERT INTO ids VALUES (_nome, v_ag);
    INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, method, status, provider, provider_payment_id)
    VALUES (pg_temp.id('loja'), v_ag, pg_temp.id('cliente'), _online, 0, 'CARD', 'PAID', 'STRIPE', 'pi_prova' || replace(v_ag::text, '-', ''));
  END IF;
  INSERT INTO public.comandas (shop_id, client_id, appointment_id, status) VALUES (pg_temp.id('loja'), pg_temp.id('cliente'), v_ag, 'open') RETURNING id INTO v_com;
  INSERT INTO ids VALUES ('c:' || _nome, v_com);
  FOREACH i IN ARRAY string_to_array(_itens, ',') LOOP
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
    VALUES (v_com, pg_temp.id('loja'), split_part(i, ':', 1), CASE split_part(i, ':', 1) WHEN 'service' THEN pg_temp.id('serv') END, 'Item', split_part(i, ':', 2)::integer, 1, split_part(i, ':', 2)::integer);
  END LOOP;
END $f$;
CREATE FUNCTION pg_temp.guardado(_nome text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(string_agg(p.forma || ' ' || p.valor_cents, ',' ORDER BY p.forma), 'nada') FROM private.brizu_formas_da_comanda AS p WHERE p.comanda_id = pg_temp.id('c:' || _nome)
$f$;

-- 1) metade em dinheiro, metade no Pix: uma receita só, e a gaveta soma só o dinheiro
DO $$
BEGIN
  PERFORM pg_temp.abre_caixa();
  PERFORM pg_temp.abre('a', 'service:5000,other:5000');
  PERFORM pg_temp.igual('fecha', pg_temp.fecha('recepcao', 'a', '{"cash": 6000, "pix": 4000}'), 'true:10000');
  PERFORM pg_temp.igual('uma receita', pg_temp.livro('a'), 'income 10000 varias caixa hoje');
  PERFORM pg_temp.igual('as partes', pg_temp.guardado('a'), 'cash 6000,pix 4000');
  PERFORM pg_temp.igual('a gaveta', pg_temp.gaveta(), '16000');
  PERFORM pg_temp.igual('de novo não grava', pg_temp.fecha('recepcao', 'a', '{"cash": 6000, "pix": 4000}'), 'false:10000:comanda_nao_esta_aberta');
  PERFORM pg_temp.igual('a gaveta não dobra', pg_temp.gaveta(), '16000');
  -- uma forma só pelo caminho novo é igual ao antigo
  PERFORM pg_temp.abre('uma', 'other:2000');
  PERFORM pg_temp.igual('uma forma', pg_temp.fecha('recepcao', 'uma', '{"cash": 2000}'), 'true:2000');
  PERFORM pg_temp.igual('uma forma no livro', pg_temp.livro('uma') || '|' || pg_temp.guardado('uma'), 'income 2000 cash caixa hoje|nada');
  -- sinal online, desconto e três formas
  PERFORM pg_temp.abre('tres', 'service:5000,other:3000', 2000);
  PERFORM pg_temp.igual('três formas', pg_temp.fecha('recepcao', 'tres', '{"cash": 1000, "pix": 2500, "credit": 1500}', 1000, 2000), 'true:7000');
  PERFORM pg_temp.igual('partes sem o online', pg_temp.guardado('tres'), 'cash 1000,credit 1500,pix 2500');
  PERFORM pg_temp.igual('gaveta com as três', pg_temp.gaveta(), '19000');
END $$;

-- 2) o que não soma ou não vale não fecha, não gasta cupom e não deixa rastro
DO $$
DECLARE f text;
BEGIN
  INSERT INTO public.coupons (shop_id, code, kind, value) VALUES (pg_temp.id('loja'), 'PROVA10', 'percent', 10);
  PERFORM pg_temp.abre('b', 'service:5000');
  PERFORM pg_temp.igual('um centavo a menos', pg_temp.fecha('recepcao', 'b', '{"cash": 2500, "pix": 2499}'), '22023:formas_nao_somam');
  PERFORM pg_temp.igual('um centavo a mais', pg_temp.fecha('recepcao', 'b', '{"cash": 2500, "pix": 2501}'), '22023:formas_nao_somam');
  PERFORM pg_temp.igual('cupom muda a conta', pg_temp.fecha('recepcao', 'b', '{"cash": 2500, "pix": 2500}', 0, 0, 'PROVA10'), '22023:formas_nao_somam');
  PERFORM pg_temp.igual('o cupom não foi gasto', (SELECT count(*)::text FROM public.coupon_redemptions WHERE comanda_id = pg_temp.id('c:b')), '0');
  FOREACH f IN ARRAY ARRAY['{}', '[]', '"cash"', '{"cash": 0, "pix": 5000}', '{"cash": -1, "pix": 5001}', '{"cash": 2500.5, "pix": 2499.5}', '{"cash": "2500", "pix": 2500}',
                           '{"online": 5000}', '{"varias": 5000}', '{"vale": 2500, "pix": 2500}', '{"cash": null, "pix": 5000}', '{"cash": 99999999999, "pix": 1}'] LOOP
    PERFORM pg_temp.igual(f, pg_temp.fecha('recepcao', 'b', f::jsonb), 'false:0:forma_de_pagamento_invalida');
  END LOOP;
  PERFORM pg_temp.igual('nada no livro', pg_temp.livro('b') || '|' || pg_temp.guardado('b'), 'nada|nada');
  PERFORM pg_temp.igual('continua aberta', (SELECT status FROM public.comandas WHERE id = pg_temp.id('c:b')), 'open');
  PERFORM pg_temp.igual('com a conta certa, o cupom vale', pg_temp.fecha('recepcao', 'b', '{"cash": 2500, "pix": 2000}', 0, 0, 'PROVA10'), 'true:4500');
  PERFORM pg_temp.igual('e é gasto uma vez', (SELECT count(*)::text FROM public.coupon_redemptions WHERE comanda_id = pg_temp.id('c:b')), '1');
END $$;

-- 3) o relatório por forma soma o mesmo que o livro
DO $$
DECLARE v text;
BEGIN
  v := pg_temp.tenta('dona', format('SELECT (SELECT string_agg((l->>''metodo'') || '' '' || (l->>''liquido_cents''), '','' ORDER BY l->>''metodo'') FROM jsonb_array_elements(r->''linhas'') AS l) || ''|'' || (r->>''comandas'')
    FROM public.brizu_financeiro_pagamentos(%L, now() - interval ''1 day'', now() + interval ''1 minute'') AS r', pg_temp.id('loja')));
  PERFORM pg_temp.igual('por forma', v, 'cash 11500,credit 1500,online 2000,pix 8500|4');
  PERFORM pg_temp.igual('o mesmo que o livro', (SELECT sum(amount_cents)::text FROM public.finance_entries WHERE shop_id = pg_temp.id('loja') AND kind = 'income'), '23500');
END $$;

-- 4) corrigir só a forma, com registro, enquanto o caixa está aberto
DO $$
DECLARE q text;
BEGIN
  PERFORM pg_temp.igual('gaveta antes', pg_temp.gaveta(), '21500');
  FOREACH q IN ARRAY ARRAY['profissional', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não corrige', pg_temp.corrige(q, 'a', '{"pix": 10000}'), '42501:forbidden');
  END LOOP;
  PERFORM pg_temp.igual('soma errada', pg_temp.corrige('recepcao', 'a', '{"pix": 9999}'), 'SOMA_DIFERENTE:10000');
  PERFORM pg_temp.igual('forma que não existe', pg_temp.corrige('recepcao', 'a', '{"online": 10000}'), 'FORMA_INVALIDA');
  PERFORM pg_temp.igual('a recepção corrige', pg_temp.corrige('recepcao', 'a', '{"pix": 10000}'), 'ok');
  PERFORM pg_temp.igual('livro e partes', pg_temp.livro('a') || '|' || pg_temp.guardado('a'), 'income 10000 pix caixa hoje|nada');
  PERFORM pg_temp.igual('a gaveta acompanha', pg_temp.gaveta(), '15500');
  PERFORM pg_temp.igual('clique duplo', pg_temp.corrige('recepcao', 'a', '{"pix": 10000}'), 'ok:repetida');
  PERFORM pg_temp.igual('de uma para duas', pg_temp.corrige('gerente', 'a', '{"debit": 7000, "cash": 3000}'), 'ok');
  PERFORM pg_temp.igual('partes novas', pg_temp.guardado('a') || '|' || pg_temp.gaveta(), 'cash 3000,debit 7000|18500');
  PERFORM pg_temp.igual('o online não entra na conta', pg_temp.corrige('dona', 'tres', '{"credit": 5000}'), 'ok');
  PERFORM pg_temp.igual('a dona vê quem', pg_temp.ve('dona', 'a'), 'cash 3000/3000,debit 7000/7000:pode:2');
  PERFORM pg_temp.igual('a recepção vê as formas, não o saldo nem o registro', pg_temp.ve('recepcao', 'a'), 'cash 3000/-,debit 7000/-:pode:-');
  PERFORM pg_temp.igual('registro', (SELECT string_agg(x.feita_por || ' ' || x.antes || ' ' || x.depois, '|' ORDER BY x.depois ? 'cash') FROM private.brizu_correcoes_de_forma x WHERE x.comanda_id = pg_temp.id('c:a')),
    pg_temp.id('recepcao') || ' {"pix": 4000, "cash": 6000} {"pix": 10000}|' || pg_temp.id('gerente') || ' {"pix": 10000} {"cash": 3000, "debit": 7000}');
  -- ninguém toca nas tabelas
  FOREACH q IN ARRAY ARRAY['brizu_formas_da_comanda', 'brizu_correcoes_de_forma'] LOOP
    PERFORM pg_temp.igual(q, left(pg_temp.tenta('dona', 'SELECT count(*)::text FROM private.' || q), 5), '42501');
    PERFORM pg_temp.igual(q || ' nem o servidor', has_table_privilege('service_role', 'private.' || q, 'SELECT,INSERT,UPDATE,DELETE')::text, 'false');
  END LOOP;
  PERFORM pg_temp.igual('anônimo', (has_function_privilege('anon', 'public.brizu_corrigir_formas(uuid,jsonb)', 'EXECUTE')
    OR has_function_privilege('service_role', 'public.brizu_corrigir_formas(uuid,jsonb)', 'EXECUTE'))::text, 'false');
END $$;

-- 5) devolver por forma: avisa quando passa do que entrou por ela
DO $$
BEGIN
  PERFORM pg_temp.igual('mais dinheiro do que entrou', pg_temp.devolve('dona', 'a', 3001, 'cash'), 'FORMA_DIFERENTE:3000');
  PERFORM pg_temp.igual('nada saiu', pg_temp.gaveta(), '17500');
  PERFORM pg_temp.igual('dentro da forma', pg_temp.devolve('dona', 'a', 2000, 'cash'), 'ok');
  PERFORM pg_temp.igual('o resto da forma', pg_temp.devolve('dona', 'a', 1001, 'cash'), 'FORMA_DIFERENTE:1000');
  PERFORM pg_temp.igual('forma que não entrou', pg_temp.devolve('dona', 'a', 100, 'pix'), 'FORMA_DIFERENTE:0');
  PERFORM pg_temp.igual('ciente, segue', pg_temp.devolve('dona', 'a', 100, 'pix', true), 'ok');
  PERFORM pg_temp.igual('ciente não passa do saldo', pg_temp.devolve('dona', 'a', 7901, 'cash', true), 'ACIMA_DO_SALDO');
  PERFORM pg_temp.igual('a tela', pg_temp.ve('dona', 'a'), 'cash 3000/1000,debit 7000/7000:TEM_DEVOLUCAO:2');
  PERFORM pg_temp.igual('com devolução não corrige', pg_temp.corrige('dona', 'a', '{"pix": 10000}'), 'TEM_DEVOLUCAO');
END $$;

-- 6) comanda fechada não troca de forma por fora, nem na mesma transação de uma correção de OUTRA comanda
DO $$
BEGIN
  PERFORM pg_temp.igual('direto na tabela', pg_temp.tenta(NULL, format('UPDATE public.comandas SET payment_method = ''pix'' WHERE id = %L RETURNING id::text', pg_temp.id('c:uma'))), '55000:comanda_fechada_imutavel');
END $$;

-- 7) caixa fechado e outro dia: não corrige mais
DO $$
DECLARE v_esperado text := pg_temp.gaveta();
BEGIN
  PERFORM pg_temp.igual('o caixa fecha com a mesma conta', pg_temp.fecha_caixa(), 'true:' || v_esperado);
  PERFORM pg_temp.igual('caixa fechado', pg_temp.corrige('dona', 'uma', '{"pix": 2000}'), 'CAIXA_FECHADO');
  PERFORM pg_temp.abre('semcaixa', 'other:1000');
  PERFORM pg_temp.fecha('recepcao', 'semcaixa', '{"cash": 400, "pix": 600}');
  PERFORM pg_temp.igual('sem caixa, no mesmo dia', pg_temp.corrige('recepcao', 'semcaixa', '{"pix": 1000}'), 'ok');
  SET LOCAL session_replication_role = replica;
  UPDATE public.comandas SET closed_at = closed_at - interval '1 day' WHERE id = pg_temp.id('c:semcaixa');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('sem caixa, outro dia', pg_temp.corrige('recepcao', 'semcaixa', '{"cash": 1000}'), 'OUTRO_DIA');
  PERFORM pg_temp.abre('online', 'service:5000', 5000);
  PERFORM pg_temp.igual('tudo online', pg_temp.tenta('recepcao', format('SELECT r.ok::text FROM public.dz23_close_comanda(%L, %L, NULL, 0, NULL, NULL, 5000) AS r', pg_temp.id('loja'), pg_temp.id('c:online'))), 'true');
  PERFORM pg_temp.igual('nada a corrigir', pg_temp.corrige('dona', 'online', '{"pix": 5000}'), 'TUDO_ONLINE');
  PERFORM pg_temp.abre('aberta', 'other:1000');
  PERFORM pg_temp.igual('aberta', pg_temp.corrige('dona', 'aberta', '{"pix": 1000}'), 'COMANDA_NAO_FECHADA');
END $$;

-- 8) quem não mudou: a tela aberta antes da publicação fecha pela chamada antiga, com e sem o online; e a comanda antiga,
--    sem linha na tabela de formas, também avisa quando volta por outra forma
DO $$
BEGIN
  PERFORM pg_temp.abre_caixa();
  PERFORM pg_temp.abre('antiga', 'other:3000');
  PERFORM pg_temp.igual('chamada antiga', pg_temp.tenta('recepcao', format('SELECT r.ok || '':'' || r.total_cents FROM public.dz23_close_comanda(_shop_id => %L, _comanda_id => %L, _payment_method => ''cash'', _discount_cents => 0, _coupon_code => NULL, _created_by => %L, _pago_online_esperado => 0) AS r',
    pg_temp.id('loja'), pg_temp.id('c:antiga'), pg_temp.id('recepcao'))), 'true:3000');
  PERFORM pg_temp.abre('antiga-sinal', 'service:5000', 2000);
  PERFORM pg_temp.igual('chamada antiga com sinal', pg_temp.tenta('recepcao', format('SELECT r.ok || '':'' || r.pago_online_cents FROM public.dz23_close_comanda(_shop_id => %L, _comanda_id => %L, _payment_method => ''pix'', _pago_online_esperado => 2000) AS r',
    pg_temp.id('loja'), pg_temp.id('c:antiga-sinal'))), 'true:2000');
  PERFORM pg_temp.igual('sem linha na tabela', pg_temp.guardado('antiga') || '|' || pg_temp.guardado('antiga-sinal'), 'nada|nada');
  PERFORM pg_temp.igual('a tela lê a forma da receita', pg_temp.ve('dona', 'antiga') || '|' || pg_temp.ve('dona', 'antiga-sinal'), 'cash 3000/3000:pode:0|pix 3000/3000:pode:0');
  PERFORM pg_temp.igual('volta por outra forma', pg_temp.devolve('dona', 'antiga', 1000, 'pix'), 'FORMA_DIFERENTE:0');
  PERFORM pg_temp.igual('ciente', pg_temp.devolve('dona', 'antiga', 1000, 'pix', true), 'ok');
  PERFORM pg_temp.igual('o resto na própria forma', pg_temp.devolve('dona', 'antiga', 2000, 'cash'), 'ok');
  PERFORM pg_temp.igual('a gaveta', pg_temp.gaveta(), '11000');
END $$;

-- 9) suspenso não corrige; apagar o estabelecimento continua funcionando
DO $$
BEGIN
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('suspenso', pg_temp.corrige('dona', 'uma', '{"pix": 2000}'), '42501:shop_is_read_only');
  UPDATE public.shops SET suspensa_em = NULL WHERE id = pg_temp.id('loja');
  DELETE FROM public.shops WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('nada sobra', (SELECT count(*)::text FROM private.brizu_formas_da_comanda WHERE shop_id = pg_temp.id('loja')), '0');
END $$;

ROLLBACK;
