-- Vender produto do estoque na comanda (migração 20261124003485), pela API de verdade (roda como supabase_admin; ver
-- scripts/test-db-local.mjs).
--   fechar baixa uma vez cada produto do cadastro, com quem fechou; o mesmo produto em dois itens é uma saída só;
--   estoque curto não impede: para em zero e a diferença vai para a lista da gestão;
--   avulso, comanda cancelada, fechamento recusado e segundo clique não mexem no estoque;
--   a lista e o "já conferi" são de quem gerencia o estoque: os outros papéis são recusados, um a um.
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

DO $$
DECLARE v_loja uuid; v_loja2 uuid; q text; v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(q), 'prova-produto-' || pg_temp.id(q) || '@teste.invalid', now());
  END LOOP;
  SET LOCAL session_replication_role = origin;
  FOREACH q IN ARRAY ARRAY['dona', 'dona2'] LOOP
    -- a 20261124003451 exige o ramo em todo estabelecimento
    INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
    VALUES (pg_temp.id(q), 'Prova Produto', 'prova-produto-' || replace(pg_temp.id(q)::text, '-', ''), now() + interval '10 days',
            'America/Sao_Paulo', ARRAY['barbearia']) RETURNING id INTO v;
    INSERT INTO ids VALUES (CASE q WHEN 'dona' THEN 'loja' ELSE 'loja2' END, v);
  END LOOP;
  v_loja := pg_temp.id('loja'); v_loja2 := pg_temp.id('loja2');
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
         (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
         (v_loja, pg_temp.id('profissional'), 'professional'), (v_loja, pg_temp.id('exmembro'), 'manager'),
         (v_loja2, pg_temp.id('dona2'), 'owner') ON CONFLICT DO NOTHING;
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('exmembro');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Cliente Prova', '61900000085', pg_temp.id('cliente'));
  FOREACH q IN ARRAY ARRAY['pomada:5', 'oleo:3', 'zerado:0'] LOOP
    INSERT INTO public.products (shop_id, name, price_cents, stock_qty) VALUES (v_loja, split_part(q, ':', 1), 3000, split_part(q, ':', 2)::numeric)
    RETURNING id INTO v;
    INSERT INTO ids VALUES (split_part(q, ':', 1), v);
  END LOOP;
END $$;

-- a recepção abre a comanda e inclui os itens pela API, como a tela: 'pomada:2' é do cadastro, 'avulso:1' não
CREATE FUNCTION pg_temp.abre(_nome text, _itens text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_com uuid; i text; r text;
BEGIN
  INSERT INTO public.comandas (shop_id, status) VALUES (pg_temp.id('loja'), 'open') RETURNING id INTO v_com;
  INSERT INTO ids VALUES ('c:' || _nome, v_com);
  FOREACH i IN ARRAY string_to_array(_itens, ',') LOOP
    r := pg_temp.tenta('recepcao', format(
      'WITH x AS (INSERT INTO public.comanda_items (comanda_id, shop_id, kind, product_id, name, unit_price_cents, quantity, total_cents)
        VALUES (%L, %L, ''product'', %L, ''Item'', 3000, %s, %s) RETURNING 1) SELECT count(*) FROM x',
      v_com, pg_temp.id('loja'), pg_temp.id(split_part(i, ':', 1)), split_part(i, ':', 2), 3000 * split_part(i, ':', 2)::integer));
    PERFORM pg_temp.igual('incluir ' || i, r, '1');
  END LOOP;
END $f$;
CREATE FUNCTION pg_temp.fecha(_quem text, _nome text, _forma text DEFAULT 'pix', _desconto integer DEFAULT 0) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT r.ok || coalesce('':'' || r.reason, '''') FROM public.dz23_close_comanda(%L, %L, %L, %L) AS r',
    pg_temp.id('loja'), pg_temp.id('c:' || _nome), _forma, _desconto))
$f$;
CREATE FUNCTION pg_temp.estoque(_produto text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT trim_scale(stock_qty)::text FROM public.products WHERE id = pg_temp.id(_produto)
$f$;
-- as saídas da comanda: produto quantidade quem
CREATE FUNCTION pg_temp.saidas(_nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(p.name || ' ' || m.kind || ' ' || trim_scale(m.quantity) || ' ' || coalesce(i.nome, 'ninguém'), ',' ORDER BY p.name), 'nada')
    FROM public.stock_movements AS m JOIN public.products AS p ON p.id = m.product_id LEFT JOIN ids AS i ON i.id = m.created_by
   WHERE m.comanda_id = pg_temp.id('c:' || _nome)
$f$;
CREATE FUNCTION pg_temp.faltou(_nome text) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(p.name || ' ' || trim_scale(v.vendido) || '/' || trim_scale(v.baixado), ',' ORDER BY p.name), 'nada')
    FROM private.brizu_vendas_sem_estoque AS v JOIN public.products AS p ON p.id = v.product_id WHERE v.comanda_id = pg_temp.id('c:' || _nome)
$f$;

-- 1) baixa certa, uma vez, com quem fechou
DO $$
BEGIN
  PERFORM pg_temp.abre('a', 'pomada:1,pomada:1,avulso:4');
  PERFORM pg_temp.igual('incluir na comanda não baixa', pg_temp.estoque('pomada'), '5');
  PERFORM pg_temp.igual('forma errada não fecha', pg_temp.fecha('recepcao', 'a', 'cheque'), 'false:forma_de_pagamento_invalida');
  PERFORM pg_temp.igual('nem baixa', pg_temp.estoque('pomada'), '5');
  PERFORM pg_temp.igual('a recepção fecha', pg_temp.fecha('recepcao', 'a'), 'true');
  PERFORM pg_temp.igual('dois itens, uma saída', pg_temp.saidas('a'), 'pomada out 2 recepcao');
  PERFORM pg_temp.igual('estoque depois', pg_temp.estoque('pomada'), '3');
  PERFORM pg_temp.igual('segundo clique', pg_temp.fecha('recepcao', 'a'), 'false:comanda_nao_esta_aberta');
  PERFORM pg_temp.igual('segundo clique não baixa', pg_temp.estoque('pomada'), '3');
  PERFORM pg_temp.igual('não faltou nada', pg_temp.faltou('a'), 'nada');

  PERFORM pg_temp.abre('b', 'pomada:1');
  PERFORM pg_temp.tenta('recepcao', format('SELECT ok FROM public.dz23_cancel_comanda(%L, %L)', pg_temp.id('loja'), pg_temp.id('c:b')));
  PERFORM pg_temp.igual('cancelada', (SELECT status FROM public.comandas WHERE id = pg_temp.id('c:b')), 'canceled');
  PERFORM pg_temp.igual('cancelada não baixa', pg_temp.saidas('b') || pg_temp.estoque('pomada'), 'nada3');

  PERFORM pg_temp.abre('c', 'pomada:1');
  PERFORM pg_temp.igual('de graça também sai', pg_temp.fecha('dona', 'c', 'pix', 3000) || pg_temp.saidas('c'), 'truepomada out 1 dona');
END $$;

-- 2) estoque curto: fecha, para em zero, guarda a diferença
DO $$
BEGIN
  PERFORM pg_temp.abre('d', 'oleo:2,zerado:1,oleo:3,pomada:1');
  PERFORM pg_temp.igual('fecha sem estoque', pg_temp.fecha('recepcao', 'd'), 'true');
  PERFORM pg_temp.igual('sai o que há', pg_temp.saidas('d'), 'oleo out 3 recepcao,pomada out 1 recepcao');
  PERFORM pg_temp.igual('para em zero', pg_temp.estoque('oleo') || pg_temp.estoque('zerado') || pg_temp.estoque('pomada'), '001');
  PERFORM pg_temp.igual('a diferença', pg_temp.faltou('d'), 'oleo 5/3,zerado 1/0');
END $$;

-- 3) quem vê e quem confere
CREATE FUNCTION pg_temp.ve(_quem text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT (r->>''total'') || '':'' || jsonb_array_length(r->''vendas'') FROM public.brizu_vendas_sem_estoque(%L) AS r', pg_temp.id('loja')))
$f$;
CREATE FUNCTION pg_temp.confere(_quem text, _id bigint) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(nullif(pg_temp.tenta(_quem, format('SELECT public.brizu_conferir_venda_sem_estoque(%s)::text', _id)), ''), 'ok')
$f$;
DO $$
DECLARE q text; v_id bigint; v_outro bigint;
BEGIN
  SELECT min(id), max(id) INTO v_id, v_outro FROM private.brizu_vendas_sem_estoque WHERE shop_id = pg_temp.id('loja');
  FOREACH q IN ARRAY ARRAY['recepcao', 'profissional', 'cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não vê', pg_temp.ve(q), '42501:forbidden');
    PERFORM pg_temp.igual(q || ' não confere', pg_temp.confere(q, v_id), '42501:forbidden');
  END LOOP;
  PERFORM pg_temp.igual('linha que não existe', pg_temp.confere('dona', 0), '42501:forbidden');
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente'] LOOP
    PERFORM pg_temp.igual(q || ' vê', pg_temp.ve(q), '2:2');
  END LOOP;
  PERFORM pg_temp.igual('a gerente confere', pg_temp.confere('gerente', v_id), 'ok');
  PERFORM pg_temp.igual('a dona confere a mesma', pg_temp.confere('dona', v_id), 'ok');
  PERFORM pg_temp.igual('fica quem conferiu primeiro', (SELECT i.nome FROM private.brizu_vendas_sem_estoque v JOIN ids i ON i.id = v.conferida_por WHERE v.id = v_id), 'gerente');
  PERFORM pg_temp.igual('saiu da lista', pg_temp.ve('dona'), '1:1');
  PERFORM pg_temp.igual('conferir não mexe no estoque', pg_temp.estoque('oleo'), '0');
  PERFORM pg_temp.igual('a API não lê a tabela', left(pg_temp.tenta('dona', 'SELECT count(*) FROM private.brizu_vendas_sem_estoque'), 5), '42501');
  PERFORM pg_temp.igual('a API não chama a baixa', left(pg_temp.tenta('dona', format('SELECT private.brizu_baixar_produtos_da_comanda(%L, %L, NULL)::text',
    pg_temp.id('loja'), pg_temp.id('c:a'))), 5), '42501');
  PERFORM pg_temp.igual('visitante e servidor não chamam', (SELECT count(*)::text
    FROM unnest(ARRAY['anon', 'service_role']) p, unnest(ARRAY['public.brizu_vendas_sem_estoque(uuid)', 'public.brizu_conferir_venda_sem_estoque(bigint)']) f
   WHERE has_function_privilege(p, f, 'EXECUTE')), '0');

  -- excluir o produto não leva a pendência embora, nem o nome dele
  DELETE FROM public.products WHERE id IN (pg_temp.id('oleo'), pg_temp.id('zerado'));
  PERFORM pg_temp.igual('a pendência fica sem o produto', pg_temp.ve('dona') || (SELECT ' ' || string_agg(produto, ',' ORDER BY produto)
    FROM private.brizu_vendas_sem_estoque WHERE shop_id = pg_temp.id('loja') AND product_id IS NULL), '1:1 oleo,zerado');

  -- com o plano vencido a lista abre, e conferir espera a assinatura
  UPDATE public.shops SET trial_ends_at = now() - interval '1 day' WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('vencido vê', pg_temp.ve('dona'), '1:1');
  PERFORM pg_temp.igual('vencido não confere', pg_temp.confere('dona', v_outro), '42501:shop_is_read_only');
END $$;

ROLLBACK;
