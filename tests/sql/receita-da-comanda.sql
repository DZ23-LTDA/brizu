-- Uma comanda fechada gera UMA receita no livro (migração 20261124002790, G0-a),
-- pela API de verdade: a dona fecha a comanda como authenticated (por isso roda como
-- supabase_admin; ver scripts/test-db-local.mjs).
--   caixa aberto: um lançamento de 4500 (50,00 - 5,00), em dinheiro, na sessão, na
--     categoria Comandas, com comanda_id; o esperado do caixa é 10000 + 4500;
--   caixa fechado: um lançamento de 4500 em PIX, sem sessão;
--   o gatilho antigo (comandas_on_close) não existe mais: nenhum lançamento com o
--     desconto em dobro (4000) nem sem forma de pagamento;
--   fechar de novo é recusado e não duplica; um segundo income com o mesmo comanda_id
--     é recusado pelo índice único;
--   comanda fechada: total, desconto, forma de pagamento, status e data não mudam, e
--     ela não é apagada direto; observação e ficha do cliente continuam editáveis; a
--     exclusão da loja em cascata continua funcionando;
--   a data do lançamento é a do fechamento no fuso da loja (hoje toda loja é
--     America/Sao_Paulo: brizu_shops_fuso_unico).
-- A comanda ligada a um atendimento (uma receita com a conclusão) está em
-- tests/sql/receita-do-atendimento.sql.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- resultado de cada fechamento, lido depois fora do papel authenticated
CREATE TEMP TABLE fechou (nome text PRIMARY KEY, ok boolean, total integer, caixa boolean, motivo text)
  ON COMMIT DROP;
GRANT SELECT, INSERT ON fechou TO PUBLIC;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.confere(boolean, text), pg_temp.id(text)
  TO PUBLIC;

-- montagem: duas lojas da dona (A com caixa aberto, B sem caixa), uma comanda aberta
-- em cada, com um item de 5000
DO $$
DECLARE
  v_dona uuid := gen_random_uuid();
  v_loja_a uuid; v_loja_b uuid; v_cli uuid; v_sess uuid; v_com_a uuid; v_com_b uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'prova-receita-' || v_dona || '@teste.invalid', now());
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Receita A', 'prova-receita-a-' || replace(v_dona::text, '-', ''),
          now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_a;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Receita B', 'prova-receita-b-' || replace(v_dona::text, '-', ''),
          now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja_a, v_dona, 'owner'), (v_loja_b, v_dona, 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja_a, 'Cliente Prova Receita', '61900000077')
  RETURNING id INTO v_cli;

  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents)
  VALUES (v_loja_a, v_dona, 10000) RETURNING id INTO v_sess;

  INSERT INTO public.comandas (shop_id, client_id, opened_by) VALUES (v_loja_a, v_cli, v_dona)
  RETURNING id INTO v_com_a;
  INSERT INTO public.comandas (shop_id, opened_by) VALUES (v_loja_b, v_dona)
  RETURNING id INTO v_com_b;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (v_com_a, v_loja_a, 'other', 'Corte prova', 5000, 1, 5000),
         (v_com_b, v_loja_b, 'other', 'Pomada prova', 5000, 1, 5000);

  INSERT INTO ids VALUES ('dona', v_dona), ('loja_a', v_loja_a), ('loja_b', v_loja_b),
    ('cliente', v_cli), ('sessao', v_sess), ('com_a', v_com_a), ('com_b', v_com_b);
END $$;

-- a dona fecha as duas comandas pela API (authenticated), com R$ 5 de desconto
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.dz23_close_comanda(pg_temp.id('loja_a'), pg_temp.id('com_a'), 'cash', 500);
  INSERT INTO fechou VALUES ('a', r.ok, r.total_cents, r.cash_linked, r.reason);
  SELECT * INTO r FROM public.dz23_close_comanda(pg_temp.id('loja_b'), pg_temp.id('com_b'), 'pix', 500);
  INSERT INTO fechou VALUES ('b', r.ok, r.total_cents, r.cash_linked, r.reason);
  -- de novo: recusado, sem lançamento novo
  SELECT * INTO r FROM public.dz23_close_comanda(pg_temp.id('loja_a'), pg_temp.id('com_a'), 'cash', 500);
  INSERT INTO fechou VALUES ('a2', r.ok, r.total_cents, r.cash_linked, r.reason);
  RESET ROLE;
END $$;
RESET SESSION AUTHORIZATION;

-- conferências
DO $$
DECLARE
  v_linhas text; v_esperado integer; v_soma bigint;
BEGIN
  PERFORM pg_temp.confere((SELECT ok AND total = 4500 AND caixa FROM fechou WHERE nome = 'a'),
    'caixa aberto: o fechamento devia dar ok, total 4500 e cash_linked');
  PERFORM pg_temp.confere((SELECT ok AND total = 4500 AND NOT caixa FROM fechou WHERE nome = 'b'),
    'caixa fechado: o fechamento devia dar ok, total 4500 e cash_linked falso');
  PERFORM pg_temp.confere(
    (SELECT NOT ok AND motivo = 'comanda_nao_esta_aberta' FROM fechou WHERE nome = 'a2'),
    'fechar de novo devia ser recusado com comanda_nao_esta_aberta');

  -- exatamente uma receita por loja (a comparação nula não esconde linha nenhuma)
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM public.finance_entries WHERE shop_id = pg_temp.id('loja_a')) = 1
    AND (SELECT count(*) FROM public.finance_entries WHERE shop_id = pg_temp.id('loja_b')) = 1,
    'cada comanda devia gerar exatamente um lançamento; vieram '
      || (SELECT count(*) FROM public.finance_entries WHERE shop_id = pg_temp.id('loja_a')) || ' e '
      || (SELECT count(*) FROM public.finance_entries WHERE shop_id = pg_temp.id('loja_b')));

  -- caixa aberto: o lançamento é o certo
  SELECT string_agg(f.amount_cents || ':' || coalesce(f.payment_method, '-') || ':'
                    || (f.cash_session_id IS NOT DISTINCT FROM pg_temp.id('sessao'))::text || ':'
                    || coalesce(c.name, '-') || ':'
                    || (f.comanda_id IS NOT DISTINCT FROM pg_temp.id('com_a'))::text || ':'
                    || (f.created_by IS NOT DISTINCT FROM pg_temp.id('dona'))::text, ',')
    INTO v_linhas
    FROM public.finance_entries f LEFT JOIN public.finance_categories c ON c.id = f.category_id
   WHERE f.shop_id = pg_temp.id('loja_a');
  PERFORM pg_temp.confere(v_linhas = '4500:cash:true:Comandas:true:true',
    'caixa aberto: esperado um lançamento 4500:cash:sessão:Comandas:comanda:dona, veio ' || coalesce(v_linhas, 'nada'));

  -- caixa fechado: exatamente um lançamento, sem sessão, com a forma de pagamento
  SELECT string_agg(f.amount_cents || ':' || coalesce(f.payment_method, '-') || ':'
                    || (f.cash_session_id IS NULL)::text || ':' || coalesce(c.name, '-')
                    || ':' || (f.comanda_id IS NOT DISTINCT FROM pg_temp.id('com_b'))::text, ',')
    INTO v_linhas
    FROM public.finance_entries f LEFT JOIN public.finance_categories c ON c.id = f.category_id
   WHERE f.shop_id = pg_temp.id('loja_b');
  PERFORM pg_temp.confere(v_linhas = '4500:pix:true:Comandas:true',
    'caixa fechado: esperado um lançamento 4500:pix:sem sessão:Comandas:comanda, veio ' || coalesce(v_linhas, 'nada'));

  -- a data é a do fechamento no fuso da loja, não a data UTC
  PERFORM pg_temp.confere(
    (SELECT f.entry_date = (c.closed_at AT TIME ZONE 'America/Sao_Paulo')::date
       FROM public.finance_entries f JOIN public.comandas c ON c.id = f.comanda_id
      WHERE f.comanda_id = pg_temp.id('com_a')),
    'a data do lançamento devia ser a do fechamento em America/Sao_Paulo');

  -- o gatilho antigo saiu
  PERFORM pg_temp.confere(
    NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'comandas_on_close')
    AND to_regprocedure('public.on_comanda_closed()') IS NULL,
    'o gatilho comandas_on_close e a função on_comanda_closed deviam ter saído');

  -- o caixa: só o dinheiro da sessão (10000 + 4500)
  SELECT coalesce(sum(amount_cents), 0) INTO v_soma
    FROM public.finance_entries
   WHERE cash_session_id = pg_temp.id('sessao') AND payment_method = 'cash' AND kind = 'income';
  PERFORM pg_temp.confere(10000 + v_soma = 14500,
    'o esperado do caixa devia ser 14500, veio ' || (10000 + v_soma));
END $$;

-- o esperado do caixa pela RPC de verdade
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r record;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.dz23_close_cash_session(pg_temp.id('sessao'), 14500);
  INSERT INTO fechou VALUES ('caixa', r.ok, r.expected_cents, r.difference_cents = 0, r.reason);
  RESET ROLE;
END $$;
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere((SELECT ok AND total = 14500 AND caixa FROM fechou WHERE nome = 'caixa'),
    'dz23_close_cash_session devia esperar 14500, sem diferença');
END $$;

-- receita prévia com o mesmo comanda_id: o fechamento aborta inteiro (a comanda
-- continua aberta), em vez de fechar sem lançamento
DO $$
DECLARE v_com uuid; r record;
BEGIN
  INSERT INTO public.comandas (shop_id, opened_by) VALUES (pg_temp.id('loja_a'), pg_temp.id('dona'))
  RETURNING id INTO v_com;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (v_com, pg_temp.id('loja_a'), 'other', 'Prova conflito', 1000, 1, 1000);
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, description, comanda_id)
  VALUES (pg_temp.id('loja_a'), 'income', 1000, 'receita prévia de prova', v_com);
  BEGIN
    SELECT * INTO r FROM public.dz23_close_comanda(pg_temp.id('loja_a'), v_com, 'cash', 0);
    RAISE EXCEPTION 'FALHOU: fechar com receita prévia devia abortar, veio ok=%', r.ok;
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
  PERFORM pg_temp.confere((SELECT status = 'open' FROM public.comandas WHERE id = v_com),
    'a comanda devia continuar aberta depois do fechamento abortado');
  DELETE FROM public.finance_entries WHERE comanda_id = v_com;
  DELETE FROM public.comandas WHERE id = v_com;
END $$;

-- fechar fora da RPC é recusado (nenhum caminho fecha sem receita)
DO $$
DECLARE v_com uuid;
BEGIN
  INSERT INTO public.comandas (shop_id, opened_by) VALUES (pg_temp.id('loja_a'), pg_temp.id('dona'))
  RETURNING id INTO v_com;
  BEGIN
    UPDATE public.comandas SET status = 'closed', total_cents = 100, payment_method = 'cash', closed_at = now()
     WHERE id = v_com;
    RAISE EXCEPTION 'FALHOU: comanda fechada por UPDATE direto, sem receita';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    NULL;
  END;
  DELETE FROM public.comandas WHERE id = v_com;
END $$;

-- comanda_id de outra loja: recusado (uma comanda aberta, sem receita: só a guarda
-- da loja pode recusar)
DO $$
DECLARE v_livre uuid;
BEGIN
  INSERT INTO public.comandas (shop_id, opened_by) VALUES (pg_temp.id('loja_a'), pg_temp.id('dona'))
  RETURNING id INTO v_livre;
  INSERT INTO ids VALUES ('livre', v_livre);
  BEGIN
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, description, comanda_id)
    VALUES (pg_temp.id('loja_b'), 'income', 100, 'vínculo cruzado de prova', v_livre);
    RAISE EXCEPTION 'FALHOU: lançamento da loja B aceitou comanda da loja A';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;
END $$;

-- a dona, pela API, não grava comanda_id (nem para travar o fechamento de outra comanda)
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE v_recusou boolean := false;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  BEGIN
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, description, created_by, comanda_id)
    VALUES (pg_temp.id('loja_a'), 'income', 100, 'vínculo pela API', pg_temp.id('dona'), pg_temp.id('livre'));
  EXCEPTION WHEN insufficient_privilege THEN
    v_recusou := true;
  END;
  RESET ROLE;
  PERFORM pg_temp.confere(v_recusou, 'a API gravou comanda_id em finance_entries');
END $$;
RESET SESSION AUTHORIZATION;

-- um segundo income com o mesmo comanda_id: recusado pelo índice único
DO $$
BEGIN
  BEGIN
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, description, comanda_id)
    VALUES (pg_temp.id('loja_a'), 'income', 4500, 'duplicata de prova', pg_temp.id('com_a'));
    RAISE EXCEPTION 'FALHOU: o índice único devia recusar a segunda receita da comanda';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END $$;

-- comanda fechada: imutável nos campos financeiros e sem exclusão direta
DO $$
DECLARE v_campo text;
BEGIN
  FOREACH v_campo IN ARRAY ARRAY[
    'total_cents = 1', 'discount_cents = 0', 'payment_method = ''pix''',
    'status = ''canceled''', 'status = ''open''', 'closed_at = now() - interval ''1 day'''
  ] LOOP
    BEGIN
      EXECUTE format('UPDATE public.comandas SET %s WHERE id = %L', v_campo, pg_temp.id('com_a'));
      RAISE EXCEPTION 'FALHOU: comanda fechada aceitou %', v_campo;
    EXCEPTION WHEN object_not_in_prerequisite_state THEN
      NULL;
    END;
  END LOOP;

  BEGIN
    DELETE FROM public.comandas WHERE id = pg_temp.id('com_a');
    RAISE EXCEPTION 'FALHOU: comanda fechada foi apagada direto';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    NULL;
  END;

  -- nem de dentro de outro gatilho (só a cascata da loja passa)
  CREATE TEMP TABLE apaga_comanda (id uuid) ON COMMIT DROP;
  CREATE FUNCTION pg_temp.apaga_comanda() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN
    DELETE FROM public.comandas WHERE id = NEW.id;
    RETURN NEW;
  END $f$;
  CREATE TRIGGER apaga_comanda AFTER INSERT ON apaga_comanda
    FOR EACH ROW EXECUTE FUNCTION pg_temp.apaga_comanda();
  BEGIN
    INSERT INTO apaga_comanda VALUES (pg_temp.id('com_a'));
    RAISE EXCEPTION 'FALHOU: comanda fechada foi apagada de dentro de outro gatilho';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    NULL;
  END;

  -- itens de comanda fechada continuam barrados (guard_open_comanda_item_mutation)
  BEGIN
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
    VALUES (pg_temp.id('com_a'), pg_temp.id('loja_a'), 'other', 'item depois', 100, 1, 100);
    RAISE EXCEPTION 'FALHOU: comanda fechada aceitou item novo';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%comanda is not open%' THEN RAISE; END IF;
  END;

  -- observação e ficha do cliente continuam editáveis (LGPD anonimiza a ficha)
  UPDATE public.comandas SET notes = 'observação de prova', client_id = NULL
   WHERE id = pg_temp.id('com_a');
  PERFORM pg_temp.confere(
    (SELECT notes = 'observação de prova' AND client_id IS NULL AND total_cents = 4500
       FROM public.comandas WHERE id = pg_temp.id('com_a')),
    'observação e cliente deviam mudar, e o total ficar 4500');

  -- a exclusão da loja em cascata leva a comanda fechada e o lançamento juntos
  DELETE FROM public.shops WHERE id = pg_temp.id('loja_b');
  PERFORM pg_temp.confere(
    NOT EXISTS (SELECT 1 FROM public.comandas WHERE id = pg_temp.id('com_b'))
    AND NOT EXISTS (SELECT 1 FROM public.finance_entries WHERE comanda_id = pg_temp.id('com_b')),
    'apagar a loja devia levar a comanda fechada e o lançamento dela');
END $$;

ROLLBACK;
