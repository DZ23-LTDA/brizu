-- Caixa sem lançamento forjado e item de comanda coerente (migração 20261124003372, auditoria A5 e A6), pela API de
-- verdade (roda como supabase_admin; ver scripts/test-db-local.mjs). Cada ataque da auditoria é tentado e falha:
--   sessão ou movimento gravado direto, com autor, data ou situação escolhidos; sangria em caixa fechado ou de outra
--   loja; despesa da dona ou da sócia numa sessão de caixa ou com hora escolhida; nome de um serviço em outro; item negativo ou com total que não fecha; autor e preço do cadastro forjados; serviço de outra loja.
-- E o uso normal continua: abrir, sangria, suprimento, fechar; preço diferente no balcão passa e fica registrado para
-- a gestão, que é quem lê a lista.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

-- quem roda precisa poder trocar de sessão (supabase_admin). Sem isso a prova para aqui, em vez de seguir e culpar outra coisa
SET LOCAL SESSION AUTHORIZATION authenticator;
RESET SESSION AUTHORIZATION;

-- a sessão também vira a da API (authenticator): dz23_can_write e is_shop_staff olham session_user
CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_msg text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU: %: esperado %, veio %', _msg, _esperado, coalesce(_veio, 'nulo');
  END IF;
END $f$;
-- roda o comando como a pessoa e devolve 'passou', o resultado da consulta ou o código do erro
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM pg_temp.como(pg_temp.id(_quem));
  EXECUTE _sql INTO v;
  RESET SESSION AUTHORIZATION;
  RETURN coalesce(v, 'passou');
EXCEPTION WHEN OTHERS THEN
  RESET SESSION AUTHORIZATION;
  RETURN SQLSTATE;
END $f$;
-- ok ou o código da recusa das funções do caixa
CREATE FUNCTION pg_temp.caixa(_quem text, _chamada text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT CASE WHEN (r ->> ''ok'')::boolean THEN ''ok'' ELSE r ->> ''code'' END FROM public.%s AS r', _chamada))
$f$;

DO $$
DECLARE
  v_loja uuid; v_loja_b uuid; v_ro uuid; v uuid; n text;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof', 'cliente', 'estranho', 'ex_gerente', 'dona_b', 'gerente_b'] LOOP
    v := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v, 'prova-caixa-' || v || '@teste.invalid', now());
    INSERT INTO ids VALUES (n, v);
  END LOOP;
  INSERT INTO public.profiles (id, full_name) VALUES (pg_temp.id('recepcao'), 'Rita Prova')
  ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Caixa', 'prova-caixa-' || gen_random_uuid(), now() + interval '10 days') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Caixa B', 'prova-caixa-b-' || gen_random_uuid(), now() + interval '10 days') RETURNING id INTO v_loja_b;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Caixa RO', 'prova-caixa-ro-' || gen_random_uuid(), now() - interval '60 days') RETURNING id INTO v_ro;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('prof'), 'professional'),
         (v_loja, pg_temp.id('admin'), 'admin'), (v_loja, pg_temp.id('ex_gerente'), 'manager'), (v_loja_b, pg_temp.id('gerente_b'), 'manager'),
         (v_ro, pg_temp.id('recepcao'), 'reception');
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('ex_gerente');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente Prova', '11900003442', pg_temp.id('cliente'));
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES ('loja', v_loja), ('loja_b', v_loja_b), ('ro', v_ro);
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte Prova', 50, 30) RETURNING id INTO v;
  INSERT INTO ids VALUES ('corte', v);
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja_b, 'Corte B', 10, 30) RETURNING id INTO v;
  INSERT INTO ids VALUES ('corte_b', v);
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Ana Prova') RETURNING id INTO v;
  INSERT INTO ids VALUES ('ana', v);
  INSERT INTO public.products (shop_id, name, price_cents) VALUES (v_loja, 'Pomada Prova', 3000) RETURNING id INTO v;
  INSERT INTO ids VALUES ('pomada', v);
  INSERT INTO public.products (shop_id, name, price_cents) VALUES (v_loja_b, 'Pomada B', 100) RETURNING id INTO v;
  INSERT INTO ids VALUES ('pomada_b', v);
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents) VALUES (v_loja_b, pg_temp.id('dona_b'), 0) RETURNING id INTO v;
  INSERT INTO ids VALUES ('caixa_b', v);
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents) VALUES (v_ro, pg_temp.id('dona'), 0) RETURNING id INTO v;
  INSERT INTO ids VALUES ('caixa_ro', v);
END $$;

-- 1) A5: gravar direto, nem a dona
DO $$
DECLARE q text;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'gerente', 'recepcao', 'prof'] LOOP
    PERFORM pg_temp.igual(q || ' cria sessão já fechada, sem diferença', pg_temp.tenta(q, format(
      'INSERT INTO public.cash_register_sessions (shop_id, opened_by, status, opening_amount_cents, closing_amount_cents, expected_amount_cents, difference_cents, closed_by, closed_at, opened_at)
       VALUES (%L, %L, ''closed'', 0, 0, 0, 0, %L, now(), now() - interval ''3 days'') RETURNING id::text',
      pg_temp.id('loja'), pg_temp.id('gerente'), pg_temp.id('gerente'))), '42501');
    PERFORM pg_temp.igual(q || ' abre sessão direto', pg_temp.tenta(q, format(
      'INSERT INTO public.cash_register_sessions (shop_id, opened_by) VALUES (%L, %L) RETURNING id::text', pg_temp.id('loja'), pg_temp.id(q))), '42501');
  END LOOP;
END $$;

-- 2) o caixa pelas funções
DO $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.igual('profissional não abre', pg_temp.caixa('prof', format('brizu_abrir_caixa(%L, 1000)', pg_temp.id('loja'))), '42501');
  PERFORM pg_temp.igual('recepção não abre em outra loja', pg_temp.caixa('recepcao', format('brizu_abrir_caixa(%L, 1000)', pg_temp.id('loja_b'))), '42501');
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('ro');
  PERFORM pg_temp.igual('loja suspensa não abre', pg_temp.caixa('recepcao', format('brizu_abrir_caixa(%L, 1000)', pg_temp.id('ro'))), '42501');
  PERFORM pg_temp.igual('abertura negativa', pg_temp.caixa('recepcao', format('brizu_abrir_caixa(%L, -1)', pg_temp.id('loja'))), 'VALOR_INVALIDO');
  PERFORM pg_temp.igual('abertura sem valor', pg_temp.caixa('recepcao', format('brizu_abrir_caixa(%L, NULL)', pg_temp.id('loja'))), 'VALOR_INVALIDO');
  PERFORM pg_temp.igual('observação enorme', pg_temp.caixa('recepcao', format('brizu_abrir_caixa(%L, 1, repeat(''x'', 501))', pg_temp.id('loja'))), 'TEXTO_LONGO');
  PERFORM pg_temp.igual('recepção abre', pg_temp.caixa('recepcao', format('brizu_abrir_caixa(%L, 1000, ''  troco '')', pg_temp.id('loja'))), 'ok');
  PERFORM pg_temp.igual('segundo caixa', pg_temp.caixa('dona', format('brizu_abrir_caixa(%L, 0)', pg_temp.id('loja'))), 'JA_ABERTO');
  SELECT id INTO v FROM public.cash_register_sessions WHERE shop_id = pg_temp.id('loja');
  INSERT INTO ids VALUES ('caixa', v);
  PERFORM pg_temp.igual('autor, hora e situação do banco', (SELECT (opened_by = pg_temp.id('recepcao')) || ':' || (opened_at = now()) || ':' || status || ':'
    || opening_amount_cents || ':' || notes FROM public.cash_register_sessions WHERE id = v), 'true:true:open:1000:troco');

  PERFORM pg_temp.igual('sangria direta em nome da gerente, com data passada', pg_temp.tenta('recepcao', format(
    'INSERT INTO public.cash_movements (shop_id, session_id, kind, amount_cents, created_by, created_at) VALUES (%L, %L, ''sangria'', 500, %L, now() - interval ''2 days'') RETURNING id::text',
    pg_temp.id('loja'), v, pg_temp.id('gerente'))), '42501');
  PERFORM pg_temp.igual('sangria', pg_temp.caixa('recepcao', format('brizu_movimentar_caixa(%L, ''sangria'', 300, ''banco'')', v)), 'ok');
  PERFORM pg_temp.igual('suprimento', pg_temp.caixa('gerente', format('brizu_movimentar_caixa(%L, ''suprimento'', 200)', v)), 'ok');
  PERFORM pg_temp.igual('autor e hora do movimento', (SELECT string_agg(kind || ':' || amount_cents || ':' || (created_by = pg_temp.id(CASE kind WHEN 'sangria' THEN 'recepcao' ELSE 'gerente' END))
    || ':' || (created_at >= now()) || ':' || (shop_id = pg_temp.id('loja')), ',' ORDER BY kind) FROM public.cash_movements WHERE session_id = v),
    'sangria:300:true:true:true,suprimento:200:true:true:true');
  PERFORM pg_temp.igual('o esperado conta os dois', private.brizu_esperado_do_caixa(v)::text, '900');
  -- nem alterar nem apagar direto o que já foi registrado
  PERFORM pg_temp.igual('altera a sessão', pg_temp.tenta('dona', format('UPDATE public.cash_register_sessions SET opened_by = %L, opening_amount_cents = 0 WHERE id = %L RETURNING ''passou''', pg_temp.id('gerente'), v)), '42501');
  PERFORM pg_temp.igual('apaga a sessão', pg_temp.tenta('dona', format('DELETE FROM public.cash_register_sessions WHERE id = %L RETURNING ''passou''', v)), '42501');
  PERFORM pg_temp.igual('altera o movimento', pg_temp.tenta('dona', format('UPDATE public.cash_movements SET amount_cents = 1 WHERE session_id = %L RETURNING ''passou''', v)), '42501');
  PERFORM pg_temp.igual('apaga o movimento', pg_temp.tenta('dona', format('DELETE FROM public.cash_movements WHERE session_id = %L RETURNING ''passou''', v)), '42501');
  PERFORM pg_temp.igual('valor zero', pg_temp.caixa('recepcao', format('brizu_movimentar_caixa(%L, ''sangria'', 0)', v)), 'VALOR_INVALIDO');
  PERFORM pg_temp.igual('valor negativo', pg_temp.caixa('recepcao', format('brizu_movimentar_caixa(%L, ''sangria'', -5)', v)), 'VALOR_INVALIDO');
  PERFORM pg_temp.igual('tipo inventado', pg_temp.caixa('recepcao', format('brizu_movimentar_caixa(%L, ''ajuste'', 5)', v)), 'VALOR_INVALIDO');
  PERFORM pg_temp.igual('profissional não movimenta', pg_temp.caixa('prof', format('brizu_movimentar_caixa(%L, ''sangria'', 5)', v)), '42501');
  PERFORM pg_temp.igual('caixa de outra loja', pg_temp.caixa('recepcao', format('brizu_movimentar_caixa(%L, ''sangria'', 5)', pg_temp.id('caixa_b'))), '42501');
  PERFORM pg_temp.igual('caixa que não existe responde igual', pg_temp.caixa('recepcao', format('brizu_movimentar_caixa(%L, ''sangria'', 5)', gen_random_uuid())), '42501');
  PERFORM pg_temp.igual('loja suspensa', pg_temp.caixa('recepcao', format('brizu_movimentar_caixa(%L, ''sangria'', 5)', pg_temp.id('caixa_ro'))), '42501');
  PERFORM pg_temp.igual('fecha', pg_temp.tenta('recepcao', format('SELECT ok || '':'' || difference_cents FROM public.dz23_close_cash_session(%L, 900, NULL)', v)), 'true:0');
  PERFORM pg_temp.igual('sangria em caixa fechado', pg_temp.caixa('recepcao', format('brizu_movimentar_caixa(%L, ''sangria'', 5)', v)), 'CAIXA_FECHADO');
  PERFORM pg_temp.igual('nada entrou depois', (SELECT count(*)::text FROM public.cash_movements WHERE session_id = v), '2');
END $$;

-- 1c) idempotência da sangria/suprimento COMUM (auditoria A2): clique duplo, reenvio ou retry com a MESMA chave lançam uma
--     vez só; chave nova é outra operação; recusa não grava nem queima a chave; sem chave (porta interna) segue gravando.
--     No caixa_b (loja_b, dona_b é a dona), que até aqui não teve movimento.
DO $idem$
DECLARE v uuid := pg_temp.id('caixa_b'); k uuid := gen_random_uuid(); k2 uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.igual('idem: sangria com chave entra',
    pg_temp.caixa('dona_b', format('brizu_movimentar_caixa(%L, ''sangria'', 700, ''dup'', %L)', v, k)), 'ok');
  PERFORM pg_temp.igual('idem: repetir a MESMA chave não lança de novo',
    pg_temp.caixa('dona_b', format('brizu_movimentar_caixa(%L, ''sangria'', 700, ''dup'', %L)', v, k)), 'ok');
  PERFORM pg_temp.igual('idem: não duplicou', (SELECT count(*)::text FROM public.cash_movements WHERE chave = k), '1');
  -- a MESMA chave com OUTRO conteúdo (uso indevido do cliente) não casa a dedup (que amarra caixa+tipo+valor) e é barrada
  -- pelo índice único global em chave: erro (23505), não mascara o movimento de antes nem lança em dobro
  PERFORM pg_temp.igual('idem: mesma chave com valor diferente é barrada',
    pg_temp.caixa('dona_b', format('brizu_movimentar_caixa(%L, ''sangria'', 999, ''dup'', %L)', v, k)), '23505');
  PERFORM pg_temp.igual('idem: a chave reusada não gravou nada novo', (SELECT count(*)::text FROM public.cash_movements WHERE chave = k), '1');
  -- valor inválido com chave nova: recusa, sem gravar e sem queimar a chave (um retry válido com ela ainda passaria)
  PERFORM pg_temp.igual('idem: valor inválido recusa',
    pg_temp.caixa('dona_b', format('brizu_movimentar_caixa(%L, ''sangria'', 0, ''x'', %L)', v, k2)), 'VALOR_INVALIDO');
  PERFORM pg_temp.igual('idem: a recusa não gravou', (SELECT count(*)::text FROM public.cash_movements WHERE chave = k2), '0');
  -- chave nova = outra operação de verdade
  PERFORM pg_temp.igual('idem: chave nova é outra operação',
    pg_temp.caixa('dona_b', format('brizu_movimentar_caixa(%L, ''suprimento'', 300, ''outro'', %L)', v, gen_random_uuid())), 'ok');
  PERFORM pg_temp.igual('idem: duas operações distintas', (SELECT count(*)::text FROM public.cash_movements WHERE session_id = v), '2');
  -- sem chave (a porta interna do lançamento, que já tem a sua) segue gravando sem deduplicar
  PERFORM pg_temp.igual('idem: sem chave ainda grava',
    pg_temp.caixa('dona_b', format('brizu_movimentar_caixa(%L, ''sangria'', 50)', v)), 'ok');
  PERFORM pg_temp.igual('idem: três movimentos no caixa_b', (SELECT count(*)::text FROM public.cash_movements WHERE session_id = v), '3');
END $idem$;

-- 2b) o ataque de 26/12: a dona e a sócia lançavam direto no livro com a sessão de um caixa já fechado. Desde a 20261124003562
--     a API não grava no livro de jeito nenhum; o lançamento manual é de brizu_lancar (lancar-com-data-e-caixa.sql)
CREATE FUNCTION pg_temp.lanca(_quem text, _colunas text, _valores text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('INSERT INTO public.finance_entries (shop_id, created_by, amount_cents, payment_method, %s)
    VALUES (%L, %L, 1554, ''cash'', %s) RETURNING ''passou''', _colunas, pg_temp.id('loja'), pg_temp.id(_quem), _valores))
$f$;
DO $$
DECLARE q text; v_caixa text := quote_literal(pg_temp.id('caixa')); v_antes bigint := private.brizu_esperado_do_caixa(pg_temp.id('caixa')); v uuid;
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'socia'] LOOP
    PERFORM pg_temp.igual(q || ' lança no caixa fechado', pg_temp.lanca(q, 'kind, cash_session_id', '''income'', ' || v_caixa), '42501');
    PERFORM pg_temp.igual(q || ' lança no caixa fechado, com hora antiga', pg_temp.lanca(q, 'kind, cash_session_id, created_at',
      '''income'', ' || v_caixa || ', now() - interval ''3 days'''), '42501');
    PERFORM pg_temp.igual(q || ' escolhe a hora do registro', pg_temp.lanca(q, 'kind, created_at', '''expense'', now() - interval ''3 days'''), '42501');
    PERFORM pg_temp.igual(q || ' põe a hora no futuro', pg_temp.lanca(q, 'kind, created_at', '''expense'', now() + interval ''1 hour'''), '42501');
    PERFORM pg_temp.igual(q || ' lança direto na tabela', pg_temp.lanca(q, 'kind, entry_date', '''expense'', current_date - 1'), '42501');
  END LOOP;
  PERFORM pg_temp.igual('o esperado do caixa fechado não muda', private.brizu_esperado_do_caixa(pg_temp.id('caixa'))::text, v_antes::text);
  -- nem no aberto: quem liga ao caixa é a função dele, que continua funcionando
  PERFORM pg_temp.igual('abre outro', pg_temp.caixa('recepcao', format('brizu_abrir_caixa(%L, 1000)', pg_temp.id('loja'))), 'ok');
  SELECT id INTO v FROM public.cash_register_sessions WHERE shop_id = pg_temp.id('loja') AND status = 'open';
  PERFORM pg_temp.igual('dona lança no caixa aberto', pg_temp.lanca('dona', 'kind, cash_session_id', '''expense'', ' || quote_literal(v)), '42501');
END $$;

-- 3) A6: item que não fecha a conta
CREATE FUNCTION pg_temp.item(_quem text, _nome text, _preco integer, _qtd integer, _total integer, _servico uuid DEFAULT NULL, _produto uuid DEFAULT NULL)
RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents, service_id, product_id,
      incluido_por, preco_cadastro_cents, created_at) VALUES (%L, %L, %L, %L, %s, %s, %s, %L, %L, %L, %s, now() - interval ''9 days'') RETURNING ''passou''', pg_temp.id('comanda'), pg_temp.id('loja'),
      CASE WHEN _servico IS NOT NULL THEN 'service' ELSE 'product' END, _nome, _preco, _qtd, _total, _servico, _produto, pg_temp.id('gerente'), _preco))
$f$;
DO $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  SELECT id INTO v FROM public.dz23_open_comanda(pg_temp.id('loja'));
  RESET SESSION AUTHORIZATION;
  INSERT INTO ids VALUES ('comanda', v);
  PERFORM pg_temp.igual('ajuste negativo', pg_temp.item('recepcao', 'ajuste', -500, 1, -500), '23514');
  PERFORM pg_temp.igual('total negativo', pg_temp.item('recepcao', 'ajuste', 500, 1, -500), '23514');
  PERFORM pg_temp.igual('total menor que preço vezes quantidade', pg_temp.item('recepcao', 'x', 500, 3, 500), '23514');
  PERFORM pg_temp.igual('total estourado', pg_temp.item('recepcao', 'x', 2000000000, 3, 2000000000), '23514');
  PERFORM pg_temp.igual('quantidade negativa', pg_temp.item('recepcao', 'x', 500, -1, -500), '23514');
  PERFORM pg_temp.igual('serviço de outra loja', pg_temp.item('recepcao', 'x', 1000, 1, 1000, pg_temp.id('corte_b')), '23503');
  PERFORM pg_temp.igual('produto de outra loja', pg_temp.item('recepcao', 'x', 100, 1, 100, NULL, pg_temp.id('pomada_b')), '23503');
  PERFORM pg_temp.igual('serviço sem dizer qual', pg_temp.tenta('recepcao', format(
    'INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents) VALUES (%L, %L, ''service'', ''corte'', 100, 1, 100) RETURNING ''passou''',
    v, pg_temp.id('loja'))), '23514');
  PERFORM pg_temp.igual('serviço disfarçado com um produto do mesmo preço', pg_temp.item('recepcao', 'x', 3000, 1, 3000, pg_temp.id('corte'), pg_temp.id('pomada')), '23514');
  PERFORM pg_temp.igual('serviço disfarçado de avulso', pg_temp.tenta('recepcao', format(
    'INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents) VALUES (%L, %L, ''other'', %L, ''corte'', 100, 1, 100) RETURNING ''passou''',
    v, pg_temp.id('loja'), pg_temp.id('corte'))), '23514');
  -- nem o servidor grava incoerente
  BEGIN
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents) VALUES (v, pg_temp.id('loja'), 'other', 'x', 100, 1, 90);
    RAISE EXCEPTION 'FALHOU: total incoerente gravado pelo servidor';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  PERFORM pg_temp.igual('a comanda segue vazia', (SELECT total_cents::text FROM public.comandas WHERE id = v), '0');

  PERFORM pg_temp.igual('preço do cadastro', pg_temp.item('recepcao', 'corte', 5000, 1, 5000, pg_temp.id('corte')), 'passou');
  PERFORM pg_temp.igual('preço menor no balcão', pg_temp.item('recepcao', 'Coloração', 3500, 2, 7000, pg_temp.id('corte')), 'passou');
  PERFORM pg_temp.igual('produto mais caro', pg_temp.item('gerente', 'Kit completo', 3500, 1, 3500, NULL, pg_temp.id('pomada')), 'passou');
  PERFORM pg_temp.igual('avulso, sem cadastro', pg_temp.item('recepcao', 'avulso', 1000, 1, 1000), 'passou');
  PERFORM pg_temp.igual('cortesia: zero pode', pg_temp.item('recepcao', NULL, 0, 1, 0, pg_temp.id('corte')), 'passou');
  -- o nome também: o de um serviço caro num barato não aparecia em lugar nenhum
  PERFORM pg_temp.igual('autor, hora, nome e cadastro saem do banco', (SELECT string_agg(name || ':' || unit_price_cents || ':' || coalesce(preco_cadastro_cents::text, '-') || ':'
      || CASE incluido_por WHEN pg_temp.id('recepcao') THEN 'recepcao' WHEN pg_temp.id('gerente') THEN 'gerente' END || ':' || (created_at >= now()), ',' ORDER BY unit_price_cents DESC, kind DESC)
      FROM public.comanda_items WHERE comanda_id = v),
    'Corte Prova:5000:5000:recepcao:true,Corte Prova:3500:5000:recepcao:true,Pomada Prova:3500:3000:gerente:true,avulso:1000:-:recepcao:true,Corte Prova:0:5000:recepcao:true');
END $$;

-- 4) a gestão vê a diferença; ninguém mais lê a lista
DO $$
DECLARE q text; v_lista text := 'SELECT string_agg(item || '':'' || quantidade || '':'' || coalesce(cadastro_cents::text, ''avulso'') || ''>'' || cobrado_cents || '':'' || coalesce(quem, ''-''), '','' ORDER BY cobrado_cents DESC, quantidade DESC) FROM public.brizu_precos_diferentes(%L, _tipo => %L)';
BEGIN
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente'] LOOP
    PERFORM pg_temp.igual(q || ' vê as diferenças', pg_temp.tenta(q, format(v_lista, pg_temp.id('loja'), NULL)),
      'Corte Prova:2:5000>3500:Rita Prova,Pomada Prova:1:3000>3500:-,avulso:1:avulso>1000:Rita Prova,Corte Prova:1:5000>0:Rita Prova');
  END LOOP;
  PERFORM pg_temp.igual('só os avulsos', pg_temp.tenta('dona', format(v_lista, pg_temp.id('loja'), 'avulso')), 'avulso:1:avulso>1000:Rita Prova');
  PERFORM pg_temp.igual('só os preços mudados', pg_temp.tenta('dona', format(v_lista, pg_temp.id('loja'), 'preco')),
    'Corte Prova:2:5000>3500:Rita Prova,Pomada Prova:1:3000>3500:-,Corte Prova:1:5000>0:Rita Prova');
  PERFORM pg_temp.igual('filtro que não existe', pg_temp.tenta('dona', format(v_lista, pg_temp.id('loja'), 'x')), '22023');
  FOREACH q IN ARRAY ARRAY['recepcao', 'prof', 'cliente', 'estranho', 'ex_gerente', 'dona_b', 'gerente_b'] LOOP
    PERFORM pg_temp.igual(q || ' não lê a lista', pg_temp.tenta(q, format(v_lista, pg_temp.id('loja'), NULL)), '42501');
  END LOOP;
  PERFORM pg_temp.igual('quem não entrou não chama a lista',
    has_function_privilege('anon', 'public.brizu_precos_diferentes(uuid, timestamptz, uuid, text)', 'EXECUTE')::text, 'false');
  -- mudar o cadastro depois não reescreve o que foi registrado
  UPDATE public.services SET price = 35 WHERE id = pg_temp.id('corte');
  PERFORM pg_temp.igual('o cadastro daquela hora', (SELECT preco_cadastro_cents::text FROM public.comanda_items WHERE service_id IS NOT NULL AND unit_price_cents = 3500
    AND comanda_id = pg_temp.id('comanda')), '5000');
  PERFORM pg_temp.igual('cancela', pg_temp.tenta('recepcao', format('SELECT ok::text FROM public.dz23_cancel_comanda(%L, %L)', pg_temp.id('loja'), pg_temp.id('comanda'))), 'true');
  PERFORM pg_temp.igual('comanda cancelada não cobrou nada', pg_temp.tenta('dona', format(v_lista, pg_temp.id('loja'), NULL)), 'passou');
END $$;

-- 4b) serviço sem preço fixo, ou com o preço do profissional da comanda, não é preço mudado (20261124003442)
DO $$
DECLARE v uuid; v_partir uuid; v_combinar uuid;
BEGIN
  INSERT INTO public.services (shop_id, name, price, duration_minutes, preco_tipo)
  VALUES (pg_temp.id('loja'), 'Mechas Prova', 200, 30, 'a_partir_de') RETURNING id INTO v_partir;
  INSERT INTO public.services (shop_id, name, price, duration_minutes, preco_tipo)
  VALUES (pg_temp.id('loja'), 'Noiva Prova', 0, 30, 'a_combinar') RETURNING id INTO v_combinar;
  INSERT INTO public.professional_services (shop_id, professional_id, service_id, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('corte'), 90), (pg_temp.id('loja'), pg_temp.id('ana'), v_partir, 250);
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  SELECT id INTO v FROM public.dz23_open_comanda(pg_temp.id('loja'));
  RESET SESSION AUTHORIZATION;
  UPDATE ids SET id = v WHERE nome = 'comanda';
  -- sem profissional na comanda
  PERFORM pg_temp.igual('a combinar', pg_temp.item('recepcao', 'x', 70000, 1, 70000, v_combinar), 'passou');
  PERFORM pg_temp.igual('do mínimo', pg_temp.item('recepcao', 'x', 20000, 1, 20000, v_partir), 'passou');
  PERFORM pg_temp.igual('acima do mínimo', pg_temp.item('recepcao', 'x', 31000, 1, 31000, v_partir), 'passou');
  PERFORM pg_temp.igual('abaixo do mínimo', pg_temp.item('recepcao', 'x', 19900, 1, 19900, v_partir), 'passou');
  PERFORM pg_temp.igual('fixo com o preço de quem não atende', pg_temp.item('recepcao', 'x', 9000, 1, 9000, pg_temp.id('corte')), 'passou');
  -- com a Ana na comanda, vale o dela
  UPDATE public.comandas SET professional_id = pg_temp.id('ana') WHERE id = v;
  PERFORM pg_temp.igual('preço da Ana', pg_temp.item('recepcao', 'x', 9000, 2, 18000, pg_temp.id('corte')), 'passou');
  PERFORM pg_temp.igual('abaixo do mínimo da Ana', pg_temp.item('recepcao', 'x', 24000, 1, 24000, v_partir), 'passou');
  PERFORM pg_temp.igual('só o que saiu do anunciado aparece', pg_temp.tenta('dona', format(
    'SELECT string_agg(item || '':'' || quantidade || '':'' || cadastro_cents || ''>'' || cobrado_cents, '','' ORDER BY cobrado_cents DESC) FROM public.brizu_precos_diferentes(%L)', pg_temp.id('loja'))),
    'Mechas Prova:1:25000>24000,Mechas Prova:1:20000>19900,Corte Prova:1:3500>9000');
  PERFORM pg_temp.igual('cancela a 4b', pg_temp.tenta('recepcao', format('SELECT ok::text FROM public.dz23_cancel_comanda(%L, %L)', pg_temp.id('loja'), v)), 'true');
END $$;

-- 5) o preço combinado no agendamento não é mudança do balcão
DO $$
DECLARE v uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (id, shop_id, professional_id, service_id, starts_at, ends_at, price, status)
  VALUES (v, pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('corte'), now(), now() + interval '30 minutes', 45, 'confirmed');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('abre pelo atendimento', pg_temp.tenta('recepcao', format('SELECT situacao FROM public.brizu_abrir_comanda_do_atendimento(%L, %L)', pg_temp.id('loja'), v)), 'nova');
  PERFORM pg_temp.igual('sem diferença', (SELECT i.unit_price_cents || ':' || coalesce(i.preco_cadastro_cents::text, '-') FROM public.comanda_items i
    JOIN public.comandas c ON c.id = i.comanda_id WHERE c.appointment_id = v), '4500:-');
  PERFORM pg_temp.igual('o item do agendamento não é avulso', pg_temp.tenta('dona', format('SELECT count(*)::text FROM public.brizu_precos_diferentes(%L)', pg_temp.id('loja'))), '0');
END $$;

-- 5b) encher a lista não tira nenhuma diferença dela: as páginas somam tudo, sem repetir
DO $$
DECLARE v uuid; p1 uuid[]; p2 uuid[]; v_quando timestamptz; v_id uuid;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  SELECT id INTO v FROM public.dz23_open_comanda(pg_temp.id('loja'));
  RESET SESSION AUTHORIZATION;
  UPDATE ids SET id = v WHERE nome = 'comanda';
  PERFORM pg_temp.igual('a antiga', pg_temp.item('recepcao', 'a antiga', 100, 1, 100, pg_temp.id('corte')), 'passou');
  FOR i IN 1..104 LOOP
    -- metade avulso: as páginas contam os dois juntos
    PERFORM pg_temp.item('recepcao', 'enche', 3400, 1, 3400, CASE WHEN i % 2 = 0 THEN pg_temp.id('corte') END);
  END LOOP;
  -- vários na mesma hora, no limite da página: o desempate é pelo id
  SET LOCAL session_replication_role = replica;
  UPDATE public.comanda_items SET created_at = now() WHERE comanda_id = v AND unit_price_cents = 3400;
  UPDATE public.comanda_items SET created_at = now() - interval '90 days' WHERE comanda_id = v AND unit_price_cents = 100;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT array_agg(d.item_id), (array_agg(d.quando))[count(*)], (array_agg(d.item_id))[count(*)] INTO p1, v_quando, v_id
    FROM public.brizu_precos_diferentes(pg_temp.id('loja')) AS d;
  SELECT array_agg(d.item_id) INTO p2 FROM public.brizu_precos_diferentes(pg_temp.id('loja'), v_quando, v_id) AS d;
  RESET SESSION AUTHORIZATION;
  PERFORM pg_temp.igual('duas páginas', cardinality(p1) || '+' || cardinality(p2), '100+5');
  PERFORM pg_temp.igual('sem repetir', (SELECT count(DISTINCT x)::text FROM unnest(p1 || p2) AS x), '105');
  PERFORM pg_temp.igual('a antiga é a última', (SELECT unit_price_cents::text FROM public.comanda_items WHERE id = p2[5]), '100');
END $$;

-- 6) apagar a conta de quem incluiu item em comanda já fechada continua possível
DO $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('recepcao'));
  SELECT id INTO v FROM public.dz23_open_comanda(pg_temp.id('loja'));
  RESET SESSION AUTHORIZATION;
  UPDATE ids SET id = v WHERE nome = 'comanda';
  PERFORM pg_temp.igual('inclui', pg_temp.item('recepcao', 'avulso', 1000, 1, 1000), 'passou');
  PERFORM pg_temp.igual('inclui a gerente', pg_temp.item('gerente', 'avulso', 1000, 1, 1000), 'passou');
  PERFORM pg_temp.igual('fecha a comanda', pg_temp.tenta('recepcao', format('SELECT ok::text FROM public.dz23_close_comanda(%L, %L, ''pix'')', pg_temp.id('loja'), v)), 'true');
  DELETE FROM auth.users WHERE id = pg_temp.id('gerente');
  DELETE FROM auth.users WHERE id = pg_temp.id('recepcao');
END $$;

ROLLBACK;
