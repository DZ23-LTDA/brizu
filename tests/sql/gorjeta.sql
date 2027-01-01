-- Gorjeta (migração 20261124003483), pela API de verdade (roda como supabase_admin; ver scripts/test-db-local.mjs).
--   registrada no fechamento, na mesma transação, dividida entre profissionais; nada dela na receita, na comissão nem nos pontos;
--   a gaveta conta a que entrou, a entregue e a devolvida em dinheiro; entrega e devolução acontecem uma vez só;
--   dona e sócia veem todas, também de quem saiu ou foi apagado; cada profissional, só as próprias; o resto, só na comanda.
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
-- volátil: no mesmo comando da ação, STABLE leria a gaveta de antes dela
CREATE FUNCTION pg_temp.gaveta() RETURNS text LANGUAGE sql VOLATILE AS $f$
  SELECT private.brizu_esperado_do_caixa(s.id)::text FROM public.cash_register_sessions AS s WHERE s.shop_id = pg_temp.id('loja') AND s.status = 'open'
$f$;

DO $$
DECLARE v_loja uuid; v_loja2 uuid; q text; v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'dona2'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(q), 'prova-gorjeta-' || pg_temp.id(q) || '@teste.invalid', now());
    INSERT INTO public.profiles (id, full_name) VALUES (pg_temp.id(q), 'Prova ' || q) ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  END LOOP;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (pg_temp.id('dona'), 'Prova Gorjeta', 'prova-gorjeta-' || replace(pg_temp.id('dona')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}') RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (pg_temp.id('dona2'), 'Prova Gorjeta 2', 'prova-gorjeta-' || replace(pg_temp.id('dona2')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}') RETURNING id INTO v_loja2;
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

CREATE FUNCTION pg_temp.g(_prof text, _forma text, _valor integer) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object('profissional', pg_temp.id(_prof), 'forma', _forma, 'valor_cents', _valor)
$f$;
CREATE FUNCTION pg_temp.fecha(_quem text, _nome text, _forma text, _gorjetas jsonb, _desconto integer DEFAULT 0, _online integer DEFAULT 0, _formas jsonb DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT r.ok || '':'' || r.total_cents || coalesce('':'' || r.reason, '''') FROM public.dz23_close_comanda(%L, %L, %L, %L, NULL, NULL, %L, %L, %L) AS r',
    pg_temp.id('loja'), pg_temp.id('c:' || _nome), _forma, _desconto, nullif(_online, 0), _formas, _gorjetas))
$f$;
CREATE FUNCTION pg_temp.code(_quem text, _sql text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, 'SELECT coalesce(r->>''code'', ''ok'') || CASE WHEN (r->>''repetida'')::boolean THEN '':repetida'' ELSE '''' END FROM ' || _sql || ' AS r')
$f$;
CREATE FUNCTION pg_temp.da(_nome text) RETURNS uuid[] LANGUAGE sql STABLE AS $f$
  SELECT array_agg(g.id ORDER BY g.valor_cents) FROM private.brizu_gorjetas AS g WHERE g.comanda_id = pg_temp.id('c:' || _nome)
$f$;
CREATE FUNCTION pg_temp.entrega(_quem text, _ids uuid[], _forma text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.code(_quem, format('public.brizu_entregar_gorjetas(%L, %L, %L)', pg_temp.id('loja'), _ids, _forma))
$f$;
-- nome:na equipe:total, de quem falta receber
CREATE FUNCTION pg_temp.deve(_quem text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT coalesce((SELECT string_agg((p->>''nome'') || '':'' || (p->>''na_equipe'') || '':'' || (p->>''total_cents''), '','' ORDER BY p->>''nome'')
    FROM jsonb_array_elements(public.brizu_gorjetas_da_loja(%L)->''a_entregar'') AS p), ''nada'')', pg_temp.id('loja')))
$f$;
CREATE FUNCTION pg_temp.minhas(_quem text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT (r->>''a_receber_cents'') || '':'' || jsonb_array_length(r->''gorjetas'') FROM public.brizu_minhas_gorjetas(%L) AS r', pg_temp.id('loja')))
$f$;

DO $$
DECLARE v uuid;
BEGIN
  UPDATE public.professionals SET user_id = pg_temp.id('profissional') WHERE id = pg_temp.id('prof');
  INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('loja'), 'Bia Prova') RETURNING id INTO v; INSERT INTO ids VALUES ('bia', v);
  INSERT INTO public.professionals (shop_id, name, active) VALUES (pg_temp.id('loja'), 'Inativa Prova', false) RETURNING id INTO v; INSERT INTO ids VALUES ('inativa', v);
  INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('loja2'), 'De Fora') RETURNING id INTO v; INSERT INTO ids VALUES ('fora', v);
END $$;

-- 1) registrada no fechamento, dividida, e fora de tudo o que é receita
DO $$
DECLARE v_relatorio text;
BEGIN
  PERFORM pg_temp.abre_caixa();
  PERFORM pg_temp.abre('a', 'service:5000');
  PERFORM pg_temp.igual('fecha com gorjeta', pg_temp.fecha('recepcao', 'a', 'pix', jsonb_build_array(pg_temp.g('prof', 'cash', 1000), pg_temp.g('bia', 'pix', 500))), 'true:5000');
  PERFORM pg_temp.igual('a receita é só a venda', pg_temp.livro('a'), 'income 5000 pix caixa hoje');
  PERFORM pg_temp.igual('nada mais no livro', (SELECT count(*) || ':' || sum(amount_cents) FROM public.finance_entries WHERE shop_id = pg_temp.id('loja')), '1:5000');
  PERFORM pg_temp.igual('o total da comanda não muda', (SELECT total_cents::text FROM public.comandas WHERE id = pg_temp.id('c:a')), '5000');
  PERFORM pg_temp.igual('a gaveta soma só a gorjeta em dinheiro', pg_temp.gaveta(), '11000');
  PERFORM pg_temp.igual('fechar de novo não registra de novo', pg_temp.fecha('recepcao', 'a', 'pix', jsonb_build_array(pg_temp.g('prof', 'cash', 1000))) || '|' || pg_temp.gaveta(), 'false:5000:comanda_nao_esta_aberta|11000');
  v_relatorio := pg_temp.tenta('dona', format('SELECT string_agg((l->>''metodo'') || '' '' || (l->>''liquido_cents''), '','') FROM jsonb_array_elements(public.brizu_financeiro_pagamentos(%L, now() - interval ''1 day'', now() + interval ''1 minute'')->''linhas'') AS l', pg_temp.id('loja')));
  PERFORM pg_temp.igual('o relatório por forma não vê', v_relatorio, 'pix 5000');
  -- de graça, toda online e com várias formas: a gorjeta entra do mesmo jeito
  PERFORM pg_temp.abre('gratis', 'service:5000');
  PERFORM pg_temp.igual('de graça', pg_temp.fecha('recepcao', 'gratis', 'pix', jsonb_build_array(pg_temp.g('prof', 'cash', 200)), 5000), 'true:0');
  PERFORM pg_temp.abre('online', 'service:5000', 5000);
  PERFORM pg_temp.igual('toda online', pg_temp.fecha('recepcao', 'online', NULL, jsonb_build_array(pg_temp.g('prof', 'cash', 300)), 0, 5000), 'true:5000');
  PERFORM pg_temp.abre('varias', 'other:3000');
  PERFORM pg_temp.igual('várias formas', pg_temp.fecha('recepcao', 'varias', NULL, jsonb_build_array(pg_temp.g('bia', 'credit', 700)), 0, 0, '{"cash": 1000, "pix": 2000}'), 'true:3000');
  PERFORM pg_temp.igual('a gaveta das quatro', pg_temp.gaveta(), '12500');
END $$;

-- comissão e pontos: o mesmo atendimento, com e sem gorjeta
DO $$
DECLARE q text;
BEGIN
  UPDATE public.professionals SET commission_pct = 40 WHERE id = pg_temp.id('prof');
  FOREACH q IN ARRAY ARRAY['com', 'sem'] LOOP
    PERFORM pg_temp.abre(q, 'service:5000', 1000);
    PERFORM pg_temp.igual(q || ' gorjeta', pg_temp.fecha('recepcao', q, 'pix', CASE q WHEN 'com' THEN jsonb_build_array(pg_temp.g('prof', 'pix', 2000)) END, 0, 1000), 'true:5000');
    PERFORM set_config('request.jwt.claims', '', true);
    UPDATE public.appointments SET status = 'completed' WHERE id = pg_temp.id(q);
  END LOOP;
  PERFORM pg_temp.igual('a mesma comissão', (SELECT amount::text FROM public.commissions WHERE appointment_id = pg_temp.id('com')), (SELECT amount::text FROM public.commissions WHERE appointment_id = pg_temp.id('sem')));
  PERFORM pg_temp.igual('há comissão', (SELECT count(*)::text FROM public.commissions WHERE appointment_id IN (pg_temp.id('com'), pg_temp.id('sem'))), '2');
  PERFORM pg_temp.igual('os mesmos pontos', (SELECT count(DISTINCT t.points_delta) || ':' || count(*) FROM public.loyalty_transactions AS t WHERE t.appointment_id IN (pg_temp.id('com'), pg_temp.id('sem')) AND t.kind = 'earn_points'), '1:2');
END $$;

-- 2) o que não vale não fecha nem deixa rastro
DO $$
DECLARE x jsonb;
BEGIN
  PERFORM pg_temp.abre('b', 'service:5000');
  FOREACH x IN ARRAY ARRAY['[]', '{}', '"x"', '[1]', '[null]', '[{}]']::jsonb[] || ARRAY[
      jsonb_build_array(pg_temp.g('prof', 'cash', 0)), jsonb_build_array(pg_temp.g('prof', 'cash', -5)), jsonb_build_array(pg_temp.g('prof', 'online', 100)), jsonb_build_array(pg_temp.g('prof', 'vale', 100)),
      jsonb_build_array(pg_temp.g('prof', NULL, 100)), jsonb_build_array(pg_temp.g('inativa', 'pix', 100)), jsonb_build_array(pg_temp.g('fora', 'pix', 100)),
      jsonb_build_array(pg_temp.g('ninguem', 'pix', 100)), jsonb_build_array(pg_temp.g('prof', 'pix', 100) || '{"valor_cents": 10.5}'),
      jsonb_build_array(pg_temp.g('prof', 'pix', 100) || '{"valor_cents": "100"}'), jsonb_build_array(pg_temp.g('prof', 'pix', 100), pg_temp.g('fora', 'pix', 100))] LOOP
    PERFORM pg_temp.igual(x::text, pg_temp.fecha('recepcao', 'b', 'pix', x), 'false:0:gorjeta_invalida');
  END LOOP;
  PERFORM pg_temp.igual('nada gravado', pg_temp.livro('b') || '|' || coalesce(array_length(pg_temp.da('b'), 1), 0), 'nada|0');
  PERFORM pg_temp.igual('sem gorjeta fecha como sempre', pg_temp.fecha('recepcao', 'b', 'pix', NULL), 'true:5000');
END $$;

-- 3) quem vê o quê
DO $$
DECLARE q text;
BEGIN
  PERFORM pg_temp.igual('a dona vê a quem deve', pg_temp.deve('dona'), 'Bia Prova:true:1200,Prova Prof:true:3500');
  PERFORM pg_temp.igual('a sócia também', pg_temp.deve('socia'), 'Bia Prova:true:1200,Prova Prof:true:3500');
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'profissional', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não vê a lista', pg_temp.deve(q), '42501:forbidden');
    PERFORM pg_temp.igual(q || ' não entrega', pg_temp.entrega(q, pg_temp.da('a'), 'pix'), '42501:forbidden');
    PERFORM pg_temp.igual(q || ' não desfaz', pg_temp.code(q, format('public.brizu_desfazer_entrega_da_gorjeta(%L)', (pg_temp.da('a'))[1])), '42501:forbidden');
    PERFORM pg_temp.igual(q || ' não devolve', pg_temp.code(q, format('public.brizu_devolver_gorjeta(%L, ''pix'')', (pg_temp.da('a'))[1])), '42501:forbidden');
  END LOOP;
  PERFORM pg_temp.igual('a profissional vê as próprias', pg_temp.minhas('profissional'), '3500:4');
  PERFORM pg_temp.igual('quem não atende vê zero', pg_temp.minhas('recepcao'), '0:0');
  PERFORM pg_temp.igual('estranho', pg_temp.minhas('dona2'), '42501:forbidden');
  PERFORM pg_temp.igual('a recepção vê na comanda, sem a entrega', pg_temp.tenta('recepcao', format('SELECT string_agg((g->>''nome'') || '' '' || (g->>''valor_cents'') || '' '' || coalesce(g->>''entregue'', ''-''), '','' ORDER BY g->>''nome'')
    FROM jsonb_array_elements(public.brizu_devolucoes_da_comanda(%L)->''gorjetas'') AS g', pg_temp.id('c:a'))), 'Bia Prova 500 -,Prova Prof 1000 -');
  -- a comanda mostra a gorjeta de todos: quem só atende não a lê, nem a própria, por ali
  PERFORM pg_temp.igual('a profissional não lê as das colegas pela comanda', pg_temp.tenta('profissional', format('SELECT public.brizu_devolucoes_da_comanda(%L)::text', pg_temp.id('c:a'))), '42501:forbidden');
  PERFORM pg_temp.igual('ninguém lê a tabela', left(pg_temp.tenta('dona', 'SELECT count(*)::text FROM private.brizu_gorjetas'), 5), '42501');
  PERFORM pg_temp.igual('nem o servidor', has_table_privilege('service_role', 'private.brizu_gorjetas', 'SELECT,INSERT,UPDATE,DELETE')::text, 'false');
END $$;

-- "baixar meus dados": o profissional leva as próprias, sem a comanda nem quem deu; a recepção não leva as de ninguém
DO $$
DECLARE v_dela jsonb; v_recepcao jsonb;
BEGIN
  SET LOCAL ROLE service_role;
  v_dela := public.exportar_dados_do_titular(pg_temp.id('profissional'), '203.0.113.9', 'teste/1.0');
  v_recepcao := public.exportar_dados_do_titular(pg_temp.id('recepcao'), '203.0.113.9', 'teste/1.0');
  RESET ROLE;
  PERFORM pg_temp.igual('as próprias', (SELECT count(*) || ':' || sum((g->>'valor_centavos')::integer) FROM jsonb_path_query(v_dela, '$.**.gorjetas[*]') AS g), '4:3500');
  PERFORM pg_temp.igual('sem a comanda', (v_dela::text LIKE '%' || pg_temp.id('c:a') || '%')::text, 'false');
  PERFORM pg_temp.igual('com a explicação', (v_dela::text LIKE '%gorjetas que passaram pelo caixa%')::text, 'true');
  PERFORM pg_temp.igual('a recepção', (SELECT count(*)::text FROM jsonb_path_query(v_recepcao, '$.**.gorjetas[*]') AS g), '0');
END $$;

-- 4) entregar uma vez, desfazer, devolver; a gaveta acompanha
DO $$
DECLARE v_a uuid[] := pg_temp.da('a');
BEGIN
  PERFORM pg_temp.igual('gaveta antes', pg_temp.gaveta(), '12500');
  PERFORM pg_temp.igual('forma que não existe', pg_temp.entrega('dona', v_a, 'online'), 'FORMA_INVALIDA');
  PERFORM pg_temp.igual('lista vazia', pg_temp.entrega('dona', '{}', 'cash'), 'LISTA_INVALIDA');
  PERFORM pg_temp.igual('uma que não existe: nenhuma sai', pg_temp.entrega('dona', v_a || gen_random_uuid(), 'cash'), 'MUDOU');
  PERFORM pg_temp.igual('entrega em dinheiro', pg_temp.entrega('dona', v_a, 'cash'), 'ok');
  PERFORM pg_temp.igual('a gaveta cai', pg_temp.gaveta(), '11000');
  PERFORM pg_temp.igual('clique duplo', pg_temp.entrega('dona', v_a, 'cash') || '|' || pg_temp.gaveta(), 'ok:repetida|11000');
  PERFORM pg_temp.igual('a sócia, ou outra forma: não é repetição', pg_temp.entrega('socia', v_a, 'cash') || '|' || pg_temp.entrega('dona', v_a, 'pix') || '|' || pg_temp.gaveta(), 'MUDOU|MUDOU|11000');
  PERFORM pg_temp.igual('misturada com outra', pg_temp.entrega('dona', v_a || pg_temp.da('gratis'), 'cash'), 'MUDOU');
  PERFORM pg_temp.igual('a profissional vê que recebeu', pg_temp.minhas('profissional'), '2500:4');
  PERFORM pg_temp.igual('desfaz', pg_temp.code('dona', format('public.brizu_desfazer_entrega_da_gorjeta(%L)', v_a[2])) || '|' || pg_temp.gaveta(), 'ok|12000');
  PERFORM pg_temp.igual('desfazer o que não saiu', pg_temp.code('dona', format('public.brizu_desfazer_entrega_da_gorjeta(%L)', v_a[2])), 'NAO_ENTREGUE');
  -- devolver a que não foi entregue: sai da lista e da gaveta
  PERFORM pg_temp.igual('devolve ao cliente', pg_temp.code('dona', format('public.brizu_devolver_gorjeta(%L, ''cash'')', v_a[2])) || '|' || pg_temp.gaveta(), 'ok|11000');
  PERFORM pg_temp.igual('devolver de novo', pg_temp.code('dona', format('public.brizu_devolver_gorjeta(%L, ''cash'')', v_a[2])) || '|' || pg_temp.gaveta(), 'ok:repetida|11000');
  PERFORM pg_temp.igual('devolver por outra forma não é repetição', pg_temp.code('dona', format('public.brizu_devolver_gorjeta(%L, ''pix'')', v_a[2])), 'MUDOU');
  PERFORM pg_temp.igual('devolvida não se entrega', pg_temp.entrega('dona', ARRAY[v_a[2]], 'pix'), 'MUDOU');
  PERFORM pg_temp.igual('saiu da conta da profissional', pg_temp.minhas('profissional'), '2500:4');
  -- já entregue: o estabelecimento devolve do próprio bolso
  PERFORM pg_temp.igual('devolve a já entregue', pg_temp.code('dona', format('public.brizu_devolver_gorjeta(%L, ''cash'')', v_a[1])) || '|' || pg_temp.gaveta(), 'ok|10500');
  -- devolver o serviço não mexe na gorjeta
  PERFORM pg_temp.igual('devolver o serviço', pg_temp.code('dona', format('public.brizu_devolver_no_balcao(%L, 5000, ''pix'', ''prova'', gen_random_uuid())', pg_temp.id('c:com'))), 'ACIMA_DO_SALDO');
  PERFORM pg_temp.igual('só a parte do balcão', pg_temp.code('dona', format('public.brizu_devolver_no_balcao(%L, 4000, ''pix'', ''prova'', gen_random_uuid())', pg_temp.id('c:com'))), 'ok');
  PERFORM pg_temp.igual('a gorjeta continua devida', (SELECT count(*)::text FROM private.brizu_gorjetas WHERE id = ANY (pg_temp.da('com')) AND devolvida_em IS NULL AND entregue_em IS NULL), '1');
END $$;

-- 5) o caixa fecha com a gorjeta na conta, e depois disso dinheiro exige outro caixa
DO $$
DECLARE v_sessao uuid := (SELECT id FROM public.cash_register_sessions WHERE shop_id = pg_temp.id('loja') AND status = 'open');
BEGIN
  PERFORM pg_temp.igual('conta antes', pg_temp.tenta('recepcao', format('SELECT public.brizu_contar_caixa(%L, 0) ->> ''ok''', v_sessao)), 'true');
  PERFORM pg_temp.igual('linha do caixa', pg_temp.tenta('recepcao', format('SELECT (r->>''entrou_cents'') || '':'' || (r->>''saiu_cents'') FROM public.brizu_gorjetas_do_caixa(%L) AS r', v_sessao)), '1500:2000');
  PERFORM pg_temp.igual('a profissional não vê o caixa', pg_temp.tenta('profissional', format('SELECT public.brizu_gorjetas_do_caixa(%L)::text', v_sessao)), '42501:forbidden');
  PERFORM pg_temp.igual('entrega para desfazer depois', pg_temp.entrega('dona', pg_temp.da('gratis'), 'cash'), 'ok');
  PERFORM pg_temp.igual('fecha', pg_temp.fecha_caixa(), 'true:10300');
  PERFORM pg_temp.igual('desfazer com o caixa fechado', pg_temp.code('dona', format('public.brizu_desfazer_entrega_da_gorjeta(%L)', (pg_temp.da('gratis'))[1])), 'CAIXA_FECHADO');
  PERFORM pg_temp.igual('dinheiro sem caixa', pg_temp.entrega('dona', pg_temp.da('online'), 'cash'), 'CAIXA_FECHADO');
  PERFORM pg_temp.igual('em Pix, sem caixa', pg_temp.entrega('dona', pg_temp.da('online'), 'pix'), 'ok');
  -- gorjeta em dinheiro sem caixa aberto: nada fecha, e nada fica gravado
  PERFORM pg_temp.abre('sem-caixa', 'service:5000');
  PERFORM pg_temp.igual('em dinheiro, sem caixa', pg_temp.fecha('recepcao', 'sem-caixa', 'pix', jsonb_build_array(pg_temp.g('prof', 'pix', 100), pg_temp.g('prof', 'cash', 100))), '22023:gorjeta_sem_caixa');
  PERFORM pg_temp.igual('a comanda continua aberta', (SELECT status FROM public.comandas WHERE id = pg_temp.id('c:sem-caixa')) || '|' || pg_temp.livro('sem-caixa') || '|' || (pg_temp.da('sem-caixa') IS NULL), 'open|nada|true');
  PERFORM pg_temp.igual('em Pix, sem caixa, fecha', pg_temp.fecha('recepcao', 'sem-caixa', 'pix', jsonb_build_array(pg_temp.g('prof', 'pix', 100))), 'true:5000');
  PERFORM pg_temp.igual('e volta', pg_temp.code('dona', format('public.brizu_devolver_gorjeta(%L, ''pix'')', (pg_temp.da('sem-caixa'))[1])), 'ok');
  UPDATE private.brizu_gorjetas SET entregue_em = entregue_em - interval '1 day' WHERE id = ANY (pg_temp.da('online'));
  PERFORM pg_temp.igual('desfazer no outro dia', pg_temp.code('dona', format('public.brizu_desfazer_entrega_da_gorjeta(%L)', (pg_temp.da('online'))[1])), 'OUTRO_DIA');
END $$;

-- 6) quem saiu da equipe, ou teve o cadastro apagado, continua na lista com o nome
DO $$
BEGIN
  UPDATE public.professionals SET active = false WHERE id = pg_temp.id('prof');
  PERFORM pg_temp.igual('saiu', pg_temp.deve('dona'), 'Bia Prova:true:700,Prova Prof:false:2000');
  DELETE FROM public.professionals WHERE id = pg_temp.id('bia');
  PERFORM pg_temp.igual('cadastro apagado', pg_temp.deve('dona'), 'Bia Prova:false:700,Prova Prof:false:2000');
  DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('profissional');
  PERFORM pg_temp.igual('fora da equipe não vê mais', pg_temp.minhas('profissional'), '42501:forbidden');
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('suspenso não entrega', pg_temp.entrega('dona', pg_temp.da('com'), 'pix'), '42501:shop_is_read_only');
  UPDATE public.shops SET suspensa_em = NULL WHERE id = pg_temp.id('loja');
  DELETE FROM public.shops WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('apagar o estabelecimento leva as gorjetas', (SELECT count(*)::text FROM private.brizu_gorjetas WHERE shop_id = pg_temp.id('loja')), '0');
END $$;

ROLLBACK;
