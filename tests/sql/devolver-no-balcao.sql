-- Devolver ao cliente no balcão e desfazer (migração 20261124003161), pela API de verdade (roda como supabase_admin;
-- ver scripts/test-db-local.mjs).
--   devolver: despesa de hoje que aponta para a receita; o dia da venda não muda; em dinheiro sai da gaveta aberta;
--   limite: o da receita gravada, menos o online e o já devolvido (comanda dividida, com desconto e de pacote);
--   o mesmo pedido duas vezes devolve uma vez só;
--   desfazer: dinheiro com a mesma sessão aberta, outras formas no mesmo dia; o rastro fica e o saldo volta;
--   com devolução, a venda não sai do livro, não diminui e a comanda não reabre nem cancela;
--   só dona e sócia devolvem e desfazem; lê quem lê a comanda; ninguém toca na tabela;
--   a devolução de balcão não vira aviso de valor online fora do livro; a Sofia soma balcão e online;
--   anonimizar a ficha apaga o motivo; apagar a loja continua funcionando.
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
CREATE FUNCTION pg_temp.devolve(_quem text, _nome text, _valor integer, _forma text, _chave uuid DEFAULT gen_random_uuid(), _motivo text DEFAULT 'não gostou do corte')
RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT coalesce(r->>''code'', ''ok'') || coalesce('':'' || (r->>''saldo_cents''), '''') || CASE WHEN (r->>''repetida'')::boolean THEN '':repetida'' ELSE '''' END
    FROM public.brizu_devolver_no_balcao(%L, %L, %L, %L, %L, true) AS r', pg_temp.id('c:' || _nome), _valor, _forma, _motivo, _chave))
$f$;
CREATE FUNCTION pg_temp.desfaz(_quem text, _chave uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT coalesce(r->>''code'', ''ok'') FROM public.brizu_desfazer_devolucao(%L) AS r', _chave))
$f$;
-- saldo:lista (valor, forma, por que não desfaz, desfeita) do jeito que a tela lê
CREATE FUNCTION pg_temp.ve(_quem text, _nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT (r->>''pode_devolver'') || '':'' || coalesce(r->>''saldo_cents'', ''-'') || '':'' || coalesce((
      SELECT string_agg((d->>''valor_cents'') || '' '' || (d->>''forma'') || '' '' || coalesce(d->>''nao_desfaz'', ''pode'') || CASE WHEN d->>''desfeita_em'' IS NOT NULL THEN '' desfeita'' ELSE '''' END, '','' ORDER BY n)
        FROM jsonb_array_elements(r->''devolucoes'') WITH ORDINALITY AS e(d, n)), ''nada'')
    FROM public.brizu_devolucoes_da_comanda(%L) AS r', pg_temp.id('c:' || _nome)))
$f$;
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
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(q), 'prova-balcao-' || pg_temp.id(q) || '@teste.invalid', now());
    INSERT INTO public.profiles (id, full_name) VALUES (pg_temp.id(q), 'Prova ' || q) ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  END LOOP;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Balcão', 'prova-balcao-' || replace(pg_temp.id('dona')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona2'), 'Prova Balcão 2', 'prova-balcao-' || replace(pg_temp.id('dona2')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v_loja2;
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
-- comanda com itens (tipo:valor) fechada pela recepção; online = pago antes pelo site, no atendimento dela
CREATE FUNCTION pg_temp.vende(_nome text, _itens text, _forma text, _desconto integer DEFAULT 0, _online integer DEFAULT 0, _dias integer DEFAULT 0) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_com uuid; v_ag uuid; v text; i text;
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
  v := pg_temp.tenta('recepcao', format('SELECT r.ok || '':'' || r.total_cents || coalesce('':'' || r.reason, '''') FROM public.dz23_close_comanda(%L, %L, %L, %L, NULL, NULL, %L) AS r',
    pg_temp.id('loja'), v_com, _forma, _desconto, nullif(_online, 0)));
  IF _dias > 0 THEN
    -- só para montar a prova: comanda fechada não muda por nenhum caminho
    SET LOCAL session_replication_role = replica;
    UPDATE public.finance_entries SET entry_date = entry_date - _dias WHERE comanda_id = v_com;
    UPDATE public.comandas SET closed_at = closed_at - _dias * interval '1 day' WHERE id = v_com;
    SET LOCAL session_replication_role = origin;
  END IF;
  RETURN v;
END $f$;

-- 1) devolver em dinheiro uma venda da semana passada: aquela semana não muda, a saída é de hoje e sai da gaveta
DO $$
DECLARE k uuid := gen_random_uuid(); k2 uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.igual('venda antiga', pg_temp.vende('a', 'service:5000', 'pix', 0, 0, 7), 'true:5000');
  PERFORM pg_temp.igual('dinheiro sem caixa aberto', pg_temp.devolve('dona', 'a', 3000, 'cash'), 'CAIXA_FECHADO');
  PERFORM pg_temp.igual('nada entrou no livro', pg_temp.livro('a'), 'income 5000 pix');
  PERFORM pg_temp.abre_caixa();
  PERFORM pg_temp.igual('devolver em dinheiro', pg_temp.devolve('dona', 'a', 3000, 'cash', k), 'ok');
  PERFORM pg_temp.igual('livro', pg_temp.livro('a'), 'income 5000 pix,expense 3000 cash caixa hoje');
  PERFORM pg_temp.igual('a gaveta cai', pg_temp.gaveta(), '7000');
  PERFORM pg_temp.igual('clique duplo', pg_temp.devolve('dona', 'a', 3000, 'cash', k), 'ok:repetida');
  PERFORM pg_temp.igual('a mesma chave com outro valor', pg_temp.devolve('dona', 'a', 100, 'cash', k), 'CHAVE_DE_OUTRO_PEDIDO');
  PERFORM pg_temp.igual('a mesma chave com outra forma', pg_temp.devolve('dona', 'a', 3000, 'pix', k), 'CHAVE_DE_OUTRO_PEDIDO');
  PERFORM pg_temp.igual('uma vez só', pg_temp.gaveta(), '7000');
  PERFORM pg_temp.igual('acima do que resta', pg_temp.devolve('socia', 'a', 2001, 'pix'), 'ACIMA_DO_SALDO:2000');
  PERFORM pg_temp.igual('a sócia devolve o resto em Pix', pg_temp.devolve('socia', 'a', 2000, 'pix', k2), 'ok');
  PERFORM pg_temp.igual('Pix não mexe na gaveta', pg_temp.gaveta(), '7000');
  PERFORM pg_temp.igual('nada mais a devolver', pg_temp.devolve('dona', 'a', 1, 'pix'), 'ACIMA_DO_SALDO:0');
  PERFORM pg_temp.igual('a tela', pg_temp.ve('dona', 'a'), 'true:0:3000 cash pode,2000 pix pode');
  PERFORM pg_temp.igual('quem fez, no livro e no rastro', (SELECT string_agg(f.created_by || ' ' || f.description, ',' ORDER BY f.amount_cents DESC) FROM public.finance_entries f WHERE f.external_ref IN ('devolucao:' || k, 'devolucao:' || k2)),
    pg_temp.id('dona') || ' Devolução ao cliente no balcão,' || pg_temp.id('socia') || ' Devolução ao cliente no balcão');
  INSERT INTO ids VALUES ('k', k), ('k2', k2);
END $$;

-- 2) o que se recusa sem gravar
DO $$
DECLARE v text; q text;
BEGIN
  PERFORM pg_temp.vende('b', 'service:5000,other:1000', 'cash');
  v := pg_temp.livro('b');
  PERFORM pg_temp.igual('zero', pg_temp.devolve('dona', 'b', 0, 'pix'), 'VALOR_INVALIDO');
  PERFORM pg_temp.igual('negativo', pg_temp.devolve('dona', 'b', -100, 'pix'), 'VALOR_INVALIDO');
  PERFORM pg_temp.igual('sem valor', pg_temp.devolve('dona', 'b', NULL, 'pix'), 'VALOR_INVALIDO');
  PERFORM pg_temp.igual('online não é balcão', pg_temp.devolve('dona', 'b', 100, 'online'), 'FORMA_INVALIDA');
  PERFORM pg_temp.igual('sem forma', pg_temp.devolve('dona', 'b', 100, NULL), 'FORMA_INVALIDA');
  PERFORM pg_temp.igual('sem motivo', pg_temp.devolve('dona', 'b', 100, 'pix', gen_random_uuid(), NULL), 'MOTIVO_INVALIDO');
  PERFORM pg_temp.igual('motivo em branco', pg_temp.devolve('dona', 'b', 100, 'pix', gen_random_uuid(), '     '), 'MOTIVO_INVALIDO');
  PERFORM pg_temp.igual('motivo longo', pg_temp.devolve('dona', 'b', 100, 'pix', gen_random_uuid(), repeat('a', 201)), 'MOTIVO_INVALIDO');
  PERFORM pg_temp.igual('sem chave', pg_temp.devolve('dona', 'b', 100, 'pix', NULL), '22023:chave_obrigatoria');
  -- a chave de outra comanda não devolve aqui nem conta o que há lá
  PERFORM pg_temp.igual('chave de outra comanda', pg_temp.devolve('dona', 'b', 3000, 'cash', pg_temp.id('k')), 'CHAVE_DE_OUTRO_PEDIDO');
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'profissional', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não devolve', pg_temp.devolve(q, 'b', 100, 'pix'), '42501:forbidden');
    PERFORM pg_temp.igual(q || ' não desfaz', pg_temp.desfaz(q, pg_temp.id('k')), '42501:forbidden');
  END LOOP;
  PERFORM pg_temp.igual('comanda que não existe', pg_temp.devolve('dona', 'nao-existe', 100, 'pix'), '42501:forbidden');
  PERFORM pg_temp.igual('devolução que não existe', pg_temp.desfaz('dona', gen_random_uuid()), '42501:forbidden');
  PERFORM pg_temp.igual('nada mudou', pg_temp.livro('b'), v);
  -- aberta e cancelada
  INSERT INTO ids SELECT 'c:aberta', gen_random_uuid(); INSERT INTO ids SELECT 'c:cancelada', gen_random_uuid();
  INSERT INTO public.comandas (id, shop_id, status) VALUES (pg_temp.id('c:aberta'), pg_temp.id('loja'), 'open'), (pg_temp.id('c:cancelada'), pg_temp.id('loja'), 'canceled');
  PERFORM pg_temp.igual('comanda aberta', pg_temp.devolve('dona', 'aberta', 100, 'pix'), 'COMANDA_NAO_FECHADA');
  PERFORM pg_temp.igual('comanda cancelada', pg_temp.devolve('dona', 'cancelada', 100, 'pix'), 'COMANDA_NAO_FECHADA');
  -- ninguém lê nem grava a tabela, nem marca devolução no livro
  FOREACH q IN ARRAY ARRAY['SELECT count(*)::text FROM private.brizu_devolucoes_de_balcao', 'DELETE FROM private.brizu_devolucoes_de_balcao'] LOOP
    PERFORM pg_temp.igual(q, left(pg_temp.tenta('dona', q), 5), '42501');
  END LOOP;
  PERFORM pg_temp.igual('nem o servidor', has_table_privilege('service_role', 'private.brizu_devolucoes_de_balcao', 'SELECT,INSERT,UPDATE,DELETE')::text, 'false');
END $$;

-- 3) o limite é o da receita gravada
DO $$
BEGIN
  -- parte online, parte no balcão: no balcão só volta a do balcão
  PERFORM pg_temp.igual('venda dividida', pg_temp.vende('dividida', 'service:5000', 'cash', 0, 2000), 'true:5000');
  PERFORM pg_temp.igual('a tela da dividida', pg_temp.ve('dona', 'dividida'), 'true:3000:nada');
  PERFORM pg_temp.igual('dividida', pg_temp.devolve('dona', 'dividida', 3001, 'pix'), 'ACIMA_DO_SALDO:3000');
  -- toda online
  PERFORM pg_temp.igual('venda online', pg_temp.vende('online', 'service:5000', NULL, 0, 5000), 'true:5000');
  PERFORM pg_temp.igual('online', pg_temp.devolve('dona', 'online', 1, 'pix'), 'ACIMA_DO_SALDO:0');
  -- com desconto: o serviço de 50 saiu por 40
  PERFORM pg_temp.igual('venda com desconto', pg_temp.vende('desconto', 'service:5000', 'credit', 1000), 'true:4000');
  PERFORM pg_temp.igual('com desconto', pg_temp.devolve('dona', 'desconto', 4001, 'pix'), 'ACIMA_DO_SALDO:4000');
  -- de graça: não há receita
  PERFORM pg_temp.igual('venda de graça', pg_temp.vende('gratis', 'service:5000', 'cash', 5000), 'true:0');
  PERFORM pg_temp.igual('de graça', pg_temp.devolve('dona', 'gratis', 1, 'pix'), 'SEM_RECEITA');
  PERFORM pg_temp.igual('a tela da de graça', pg_temp.ve('dona', 'gratis'), 'true:0:nada');
  -- a receita manda, mesmo que a comanda diga outra coisa
  SET LOCAL session_replication_role = replica;
  UPDATE public.comandas SET total_cents = 9000 WHERE id = pg_temp.id('c:desconto');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('a comanda diz 90, a receita diz 40', pg_temp.devolve('dona', 'desconto', 4001, 'pix'), 'ACIMA_DO_SALDO:4000');
END $$;
-- pacote: o serviço não vira item da comanda (preço zero), e só o produto pago volta
DO $$
DECLARE v_pac uuid; r record;
BEGIN
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
  VALUES (pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('prof'), pg_temp.id('serv'), now() + interval '90 hours', now() + interval '90 hours 30 minutes', 0, 'confirmed') RETURNING id INTO v_pac;
  PERFORM pg_temp.como('dona');
  SELECT * INTO r FROM public.brizu_abrir_comanda_do_atendimento(pg_temp.id('loja'), v_pac);
  RESET SESSION AUTHORIZATION; RESET ROLE;
  INSERT INTO ids VALUES ('c:pacote', r.comanda_id);
  PERFORM pg_temp.igual('o serviço do pacote não vira item', r.ok || ':' || (SELECT count(*) FROM public.comanda_items WHERE comanda_id = r.comanda_id), 'true:0');
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents) VALUES (r.comanda_id, pg_temp.id('loja'), 'other', 'Pomada', 2000, 1, 2000);
  PERFORM pg_temp.igual('fecha a do pacote', pg_temp.tenta('recepcao', format('SELECT ok || '':'' || total_cents FROM public.dz23_close_comanda(%L, %L, ''pix'')', pg_temp.id('loja'), r.comanda_id)), 'true:2000');
  PERFORM pg_temp.igual('pacote não vira dinheiro', pg_temp.devolve('dona', 'pacote', 2001, 'pix'), 'ACIMA_DO_SALDO:2000');
  PERFORM pg_temp.igual('a pomada volta', pg_temp.devolve('dona', 'pacote', 2000, 'pix'), 'ok');
END $$;

-- 4) com devolução, a venda não sai do livro nem muda. Cada caminho, e a lista de devoluções intacta
DO $$
DECLARE v text := pg_temp.livro('a'); v_rec uuid; q text;
  c_msg constant text := '55000:receita_com_devolucao_de_balcao';
BEGIN
  SELECT id INTO v_rec FROM public.finance_entries WHERE comanda_id = pg_temp.id('c:a');
  FOREACH q IN ARRAY ARRAY[
    format('DELETE FROM public.finance_entries WHERE id = %L', v_rec),
    format('SELECT private.brizu_tirar_do_livro(%L, NULL, NULL, 0, ''receita_saiu'')::text', v_rec),
    format('SELECT private.brizu_tirar_do_livro(%L, NULL, NULL, 4000, ''retido_corrigido'')::text', v_rec),
    format('UPDATE public.finance_entries SET amount_cents = 4000 WHERE id = %L', v_rec),
    format('UPDATE public.finance_entries SET pago_online_cents = 5000 WHERE id = %L', v_rec),
    format('UPDATE public.finance_entries SET kind = ''expense'' WHERE id = %L', v_rec),
    format('UPDATE public.finance_entries SET comanda_id = NULL WHERE id = %L', v_rec),
    format('UPDATE public.comandas SET status = ''open'', closed_at = NULL WHERE id = %L', pg_temp.id('c:a')),
    format('UPDATE public.comandas SET status = ''canceled'' WHERE id = %L', pg_temp.id('c:a')),
    format('UPDATE public.comandas SET total_cents = 100 WHERE id = %L', pg_temp.id('c:a')),
    format('UPDATE public.comandas SET discount_cents = 100 WHERE id = %L', pg_temp.id('c:a')),
    format('UPDATE public.comandas SET pago_online_cents = 100 WHERE id = %L', pg_temp.id('c:a'))] LOOP
    PERFORM pg_temp.igual(q, pg_temp.tenta(NULL, q || CASE WHEN q LIKE 'SELECT%' THEN '' ELSE ' RETURNING ''passou''' END), CASE WHEN q LIKE 'UPDATE public.comandas%' THEN '55000:comanda_fechada_imutavel' ELSE c_msg END);
    PERFORM pg_temp.igual('intacto depois de ' || q, pg_temp.livro('a'), v);
  END LOOP;
  -- o resto da linha continua livre: o dia, a observação da comanda
  PERFORM pg_temp.igual('observação da comanda', pg_temp.tenta(NULL, format('UPDATE public.comandas SET notes = ''x'' WHERE id = %L RETURNING ''passou''', pg_temp.id('c:a'))), 'passou');
  PERFORM pg_temp.igual('cancelar pela tela', pg_temp.tenta('dona', format('SELECT ok || '':'' || reason FROM public.dz23_cancel_comanda(%L, %L)', pg_temp.id('loja'), pg_temp.id('c:a'))), 'false:comanda_nao_esta_aberta');
  -- sem devolução, nada muda para a venda
  PERFORM pg_temp.igual('venda sem devolução continua livre', pg_temp.tenta(NULL, format('UPDATE public.finance_entries SET amount_cents = 5999 WHERE comanda_id = %L RETURNING ''passou''', pg_temp.id('c:b'))), 'passou');
END $$;
-- atendimento concluído com a comanda paga e devolvida: mudar a situação dele não tira a receita nem a devolução
DO $$
DECLARE v text; s text;
BEGIN
  PERFORM pg_temp.igual('devolve a dividida', pg_temp.devolve('dona', 'dividida', 1000, 'cash'), 'ok');
  v := pg_temp.livro('dividida');
  FOREACH s IN ARRAY ARRAY['completed', 'confirmed', 'canceled', 'no_show', 'confirmed'] LOOP
    PERFORM pg_temp.tenta(NULL, format('UPDATE public.appointments SET status = %L WHERE id = %L RETURNING ''passou''', s, pg_temp.id('dividida')));
    PERFORM pg_temp.igual('livro com o atendimento em ' || s, pg_temp.livro('dividida'), v);
  END LOOP;
  PERFORM pg_temp.igual('apagar o atendimento não leva a venda', pg_temp.tenta(NULL, format('UPDATE public.finance_entries SET appointment_id = NULL WHERE comanda_id = %L RETURNING ''passou''', pg_temp.id('c:dividida'))), 'passou');
  UPDATE public.finance_entries SET appointment_id = pg_temp.id('dividida') WHERE comanda_id = pg_temp.id('c:dividida');
END $$;

-- 5) a devolução de balcão não vira "valor online fora do livro", e o estorno online ao lado lança só o dele
DO $$
DECLARE v_pag uuid; v_ref uuid;
BEGIN
  PERFORM pg_temp.igual('online fora do livro', (private.brizu_online_fora_do_livro(pg_temp.id('dividida'))).fora_cents::text, '0');
  SELECT id INTO v_pag FROM public.customer_payments WHERE appointment_id = pg_temp.id('dividida');
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SELECT id INTO v_ref FROM public.brizu_reservar_estorno(v_pag, 2000, 'prova-balcao', pg_temp.id('dona'), true);
  PERFORM public.brizu_aplicar_estorno(v_ref, 're_provabalcao', 'succeeded', NULL, NULL, (SELECT provider_payment_id FROM public.customer_payments WHERE id = v_pag));
  PERFORM pg_temp.igual('os dois no livro', pg_temp.livro('dividida'), 'income 5000 cash caixa hoje,expense 1000 cash caixa hoje,expense 2000 online hoje');
  PERFORM pg_temp.igual('o estorno não gasta o saldo do balcão', pg_temp.ve('dona', 'dividida'), 'true:2000:1000 cash pode');
  PERFORM pg_temp.igual('ainda nada fora do livro', (private.brizu_online_fora_do_livro(pg_temp.id('dividida'))).fora_cents::text, '0');
END $$;

-- 6) desfazer
DO $$
DECLARE k uuid := pg_temp.id('k'); k2 uuid := pg_temp.id('k2'); v_antes text := pg_temp.gaveta(); v_meia timestamptz; k3 uuid := gen_random_uuid(); v_limpo text;
BEGIN
  PERFORM pg_temp.igual('desfaz o dinheiro', pg_temp.desfaz('socia', k), 'ok');
  PERFORM pg_temp.igual('a gaveta volta', pg_temp.gaveta(), (v_antes::integer + 3000)::text);
  PERFORM pg_temp.igual('desfazer duas vezes', pg_temp.desfaz('dona', k), 'JA_DESFEITA');
  PERFORM pg_temp.igual('a gaveta volta uma vez só', pg_temp.gaveta(), (v_antes::integer + 3000)::text);
  PERFORM pg_temp.igual('o pedido desfeito não volta com a mesma chave', pg_temp.devolve('dona', 'a', 3000, 'cash', k), 'JA_DESFEITA');
  PERFORM pg_temp.igual('o saldo volta e a linha fica', pg_temp.ve('dona', 'a'), 'true:3000:3000 cash JA_DESFEITA desfeita,2000 pix pode');
  PERFORM pg_temp.igual('quem fez e quem desfez', pg_temp.tenta('gerente', format('SELECT (r->''devolucoes''->0->>''feita_por'') || '','' || (r->''devolucoes''->0->>''desfeita_por'') || '','' || (r->''devolucoes''->0->>''motivo'') FROM public.brizu_devolucoes_da_comanda(%L) AS r', pg_temp.id('c:a'))),
    'Prova dona,Prova socia,não gostou do corte');
  PERFORM pg_temp.igual('histórico do livro', (SELECT motivo || ':' || valor_antes_cents || ':' || valor_depois_cents || ':' || (feito_por = pg_temp.id('socia')) || ':' || (sessao_antes_id IS NOT NULL) FROM public.brizu_historico_do_livro WHERE comanda_id = pg_temp.id('c:a')),
    'devolucao_de_balcao_desfeita:3000:0:true:true');
  -- Pix: vale o dia do estabelecimento, não o do banco
  v_meia := private.brizu_dia_da_loja(pg_temp.id('loja'), now())::timestamp AT TIME ZONE 'America/Sao_Paulo';
  UPDATE private.brizu_devolucoes_de_balcao SET feita_em = v_meia - interval '1 second' WHERE id = k2;
  PERFORM pg_temp.igual('Pix de ontem', pg_temp.desfaz('dona', k2), 'OUTRO_DIA');
  PERFORM pg_temp.igual('a tela explica', pg_temp.ve('dona', 'a'), 'true:3000:2000 pix OUTRO_DIA,3000 cash JA_DESFEITA desfeita');
  UPDATE private.brizu_devolucoes_de_balcao SET feita_em = v_meia WHERE id = k2;
  PERFORM pg_temp.igual('Pix de hoje, desde a meia-noite', pg_temp.desfaz('dona', k2), 'ok');
  -- sem devolução de pé, a venda volta a poder mudar
  PERFORM pg_temp.igual('livro limpo', pg_temp.livro('a'), 'income 5000 pix');
  PERFORM pg_temp.igual('a venda volta a mudar', pg_temp.tenta(NULL, format('UPDATE public.finance_entries SET amount_cents = 4999 WHERE comanda_id = %L RETURNING ''passou''', pg_temp.id('c:a'))), 'passou');
  UPDATE public.finance_entries SET amount_cents = 5000 WHERE comanda_id = pg_temp.id('c:a');
  -- dinheiro: a virada do dia não impede, o caixa fechado impede, e abrir outro não resolve
  PERFORM pg_temp.igual('dinheiro de novo', pg_temp.devolve('dona', 'a', 500, 'cash', k3), 'ok');
  UPDATE private.brizu_devolucoes_de_balcao SET feita_em = now() - interval '2 days' WHERE id = k3;
  PERFORM pg_temp.igual('mesma sessão, outro dia', pg_temp.ve('dona', 'a'), 'true:4500:500 cash pode,2000 pix JA_DESFEITA desfeita,3000 cash JA_DESFEITA desfeita');
  v_limpo := pg_temp.gaveta();
  PERFORM pg_temp.igual('fecha o caixa com a devolução descontada', pg_temp.fecha_caixa(), 'true:' || v_limpo);
  PERFORM pg_temp.igual('caixa fechado', pg_temp.desfaz('dona', k3), 'CAIXA_FECHADO');
  PERFORM pg_temp.abre_caixa();
  PERFORM pg_temp.igual('outro caixa aberto não serve', pg_temp.desfaz('dona', k3), 'CAIXA_FECHADO');
  PERFORM pg_temp.igual('nada saiu do livro', pg_temp.livro('a'), 'income 5000 pix,expense 500 cash caixa hoje');
END $$;

-- 7) lê as devoluções quem lê a comanda, com a regra da própria tabela; o saldo só para quem devolve
DO $$
DECLARE q text; n text; v_rls text; v text;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'dona2'] LOOP
    FOREACH n IN ARRAY ARRAY['a', 'b', 'aberta', 'cancelada', 'dividida'] LOOP
      v_rls := pg_temp.tenta(q, format('SELECT count(*)::text FROM public.comandas WHERE id = %L', pg_temp.id('c:' || n)));
      v := pg_temp.ve(q, n);
      PERFORM pg_temp.igual(q || ' em ' || n || ' (' || v || ')', (v <> '42501:forbidden')::text, (v_rls = '1')::text);
      IF v_rls = '1' THEN
        PERFORM pg_temp.igual(q || ' em ' || n || ': devolve?', split_part(v, ':', 1), (q IN ('dona', 'socia'))::text);
        PERFORM pg_temp.igual(q || ' em ' || n || ': vê o saldo?', (split_part(v, ':', 2) <> '-')::text, (q IN ('dona', 'socia') AND n NOT IN ('aberta', 'cancelada'))::text);
      END IF;
    END LOOP;
  END LOOP;
  -- a prova tem de ter visto os dois lados da recepção: a venda de hoje e a da semana passada
  PERFORM pg_temp.igual('recepção, a de hoje', pg_temp.ve('recepcao', 'dividida'), 'false:-:1000 cash CAIXA_FECHADO');
  PERFORM pg_temp.igual('recepção, a antiga', pg_temp.ve('recepcao', 'a'), '42501:forbidden');
  PERFORM pg_temp.igual('sem sessão', (has_function_privilege('anon', 'public.brizu_devolucoes_da_comanda(uuid)', 'EXECUTE') OR has_function_privilege('anon', 'public.brizu_devolver_no_balcao(uuid,integer,text,text,uuid,boolean)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.brizu_desfazer_devolucao(uuid)', 'EXECUTE') OR has_function_privilege('anon', 'public.brizu_sofia_devolvido(uuid,timestamptz)', 'EXECUTE'))::text, 'false');
END $$;

-- 8) a Sofia: balcão e online somados, pelo dia da devolução; só dona e sócia
DO $$
DECLARE q text; c text := format('SELECT public.brizu_sofia_devolvido(%L, now() - interval ''30 days'')::text', pg_temp.id('loja'));
BEGIN
  -- 500 da 'a', 1000 e 2000 (online) da dividida, 2000 da pomada
  PERFORM pg_temp.igual('devolvido', pg_temp.tenta('dona', c), '5500');
  PERFORM pg_temp.igual('a sócia', pg_temp.tenta('socia', c), '5500');
  UPDATE public.finance_entries SET entry_date = entry_date - 40 WHERE external_ref LIKE 'estorno:%' AND shop_id = pg_temp.id('loja');
  PERFORM pg_temp.igual('fora do período', pg_temp.tenta('dona', c), '3500');
  -- despesa comum não é devolução
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, payment_method) VALUES (pg_temp.id('loja'), 'expense', 777, 'pix');
  PERFORM pg_temp.igual('despesa comum', pg_temp.tenta('dona', c), '3500');
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'profissional', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não soma', left(pg_temp.tenta(q, c), 5), '42501');
  END LOOP;
END $$;

-- 9) suspenso pela plataforma: não devolve nem desfaz
DO $$
DECLARE k uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.igual('antes da suspensão', pg_temp.devolve('dona', 'b', 100, 'pix', k), 'ok');
  -- o vencido devolve (plano-vencido-devolve-ao-cliente.sql); quem não pode é o suspenso
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('a loja ficou só leitura', pg_temp.tenta('dona', format('SELECT public.dz23_can_write(%L)::text', pg_temp.id('loja'))), 'false');
  PERFORM pg_temp.igual('devolver suspenso', pg_temp.devolve('dona', 'b', 100, 'pix'), '42501:shop_is_read_only');
  PERFORM pg_temp.igual('desfazer suspenso', pg_temp.desfaz('dona', k), '42501:shop_is_read_only');
  PERFORM pg_temp.igual('ler continua', left(pg_temp.ve('dona', 'b'), 5), 'true:');
  UPDATE public.shops SET suspensa_em = NULL WHERE id = pg_temp.id('loja');
END $$;

-- 10) anonimizar a ficha apaga o motivo; apagar a loja leva tudo, sem erro
DO $$
BEGIN
  PERFORM pg_temp.igual('há motivos', (SELECT (count(motivo) > 0)::text FROM private.brizu_devolucoes_de_balcao WHERE shop_id = pg_temp.id('loja')), 'true');
  UPDATE public.clients SET name = 'Cliente Prova 2' WHERE id = pg_temp.id('cliente');
  PERFORM pg_temp.igual('mudar a ficha não apaga', (SELECT (count(motivo) > 0)::text FROM private.brizu_devolucoes_de_balcao WHERE shop_id = pg_temp.id('loja')), 'true');
  UPDATE public.clients SET anonimizada_em = now() WHERE id = pg_temp.id('cliente');
  PERFORM pg_temp.igual('motivos depois de anonimizar', (SELECT count(motivo)::text FROM private.brizu_devolucoes_de_balcao WHERE shop_id = pg_temp.id('loja')), '0');
  DELETE FROM public.shops WHERE id = pg_temp.id('loja');
  SET CONSTRAINTS ALL IMMEDIATE;
  PERFORM pg_temp.igual('a loja saiu inteira', ((SELECT count(*) FROM private.brizu_devolucoes_de_balcao WHERE shop_id = pg_temp.id('loja')) + (SELECT count(*) FROM public.finance_entries WHERE shop_id = pg_temp.id('loja')))::text, '0');
END $$;

ROLLBACK;
