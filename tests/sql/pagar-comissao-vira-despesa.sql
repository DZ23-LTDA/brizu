-- Pagar comissão vira despesa (migração 20261124003555), pela API de verdade (roda como supabase_admin; ver scripts/test-db-local.mjs).
--   um pagamento lança UMA despesa, pela comissão cheia; do caixa sai só o que foi entregue; repetir não paga nem lança de novo;
--   dinheiro exige caixa aberto; a recusa não deixa nada pela metade; só a dona e a sócia pagam e veem o total, e só por esta porta;
--   o que foi pago antes não é lançado, e a tela sabe quanto é.
-- As corridas estão em tests/sql/caixa-concorrencia.sh e tests/sql/comissoes-pagar-concorrencia.sh.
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
-- volátil: no mesmo comando da ação, STABLE leria a gaveta de antes dela
CREATE FUNCTION pg_temp.gaveta() RETURNS text LANGUAGE sql VOLATILE AS $f$
  SELECT private.brizu_esperado_do_caixa(s.id)::text FROM public.cash_register_sessions AS s WHERE s.shop_id = pg_temp.id('loja') AND s.status = 'open'
$f$;
CREATE FUNCTION pg_temp.abre_caixa(_troco integer) RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), _troco, 'open') RETURNING id
$f$;
CREATE FUNCTION pg_temp.fecha_caixa() RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta('dona', format('SELECT ok || '':'' || expected_cents FROM public.dz23_close_cash_session(%L, 0, ''prova'')',
    (SELECT s.id FROM public.cash_register_sessions AS s WHERE s.shop_id = pg_temp.id('loja') AND s.status = 'open')))
$f$;
CREATE FUNCTION pg_temp.code(_quem text, _sql text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, 'SELECT coalesce(r->>''code'', ''ok'') || CASE WHEN (r->>''repetida'')::boolean THEN '':repetida'' ELSE '''' END FROM ' || _sql || ' AS r')
$f$;
CREATE FUNCTION pg_temp.comissao(_prof text, _reais numeric) RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO public.commissions (shop_id, professional_id, amount, status, created_at)
  VALUES (pg_temp.id('loja'), pg_temp.id(_prof), _reais, 'pending', now() - interval '1 hour') RETURNING id
$f$;
-- resposta:a entregar. Paga as comissões escolhidas
CREATE FUNCTION pg_temp.paga(_quem text, _total integer, _desconto integer, _forma text, _ids uuid[], _chave uuid DEFAULT gen_random_uuid(), _saldo integer DEFAULT 0) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT concat_ws('':'', coalesce(r->>''code'', ''ok''), CASE WHEN (r->>''repetida'')::boolean THEN ''repetida'' END, r->>''a_entregar_cents'')
    FROM public.brizu_pagar_comissoes(%L, %L, %L, %L, %L, %L, %L, %L, NULL, %L) AS r',
    pg_temp.id('loja'), pg_temp.id('p:ana'), cardinality(_ids), _total, _desconto, _chave, _saldo, _forma, _ids))
$f$;
-- categoria:tipo:valor:forma:sem sessão de caixa, do menor para o maior
CREATE FUNCTION pg_temp.livro() RETURNS text LANGUAGE sql VOLATILE AS $f$
  SELECT coalesce(string_agg(concat_ws(':', k.name, f.kind, f.amount_cents, coalesce(f.payment_method, '-'), f.cash_session_id IS NULL), ',' ORDER BY f.amount_cents), 'vazio')
    FROM public.finance_entries AS f LEFT JOIN public.finance_categories AS k ON k.id = f.category_id WHERE f.shop_id = pg_temp.id('loja')
$f$;
CREATE FUNCTION pg_temp.pagas(_quem text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT concat_ws('':'', r#>>''{meses,0,pago_cents}'', r#>>''{meses,0,sem_despesa_cents}'', r#>>''{meses,1,pago_cents}'', r#>>''{meses,1,sem_despesa_cents}'',
    r#>>''{a_mao,quantidade}'', r#>>''{a_mao,total_cents}'') FROM public.brizu_comissoes_pagas(%L) AS r', pg_temp.id('loja')))
$f$;

DO $$
DECLARE v_loja uuid; v_loja2 uuid; q text; v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'ana', 'bia', 'cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(q), 'prova-paga-' || pg_temp.id(q) || '@teste.invalid', now());
    INSERT INTO public.profiles (id, full_name) VALUES (pg_temp.id(q), 'Prova ' || q) ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  END LOOP;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (pg_temp.id('dona'), 'Prova Paga', 'prova-paga-' || replace(pg_temp.id('dona')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}') RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (pg_temp.id('dona2'), 'Prova Paga 2', 'prova-paga-' || replace(pg_temp.id('dona2')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}') RETURNING id INTO v_loja2;
  INSERT INTO ids VALUES ('loja', v_loja), ('loja2', v_loja2);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'), (v_loja, pg_temp.id('gerente'), 'manager'),
         (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('ana'), 'professional'), (v_loja, pg_temp.id('bia'), 'professional'),
         (v_loja, pg_temp.id('exmembro'), 'professional'), (v_loja2, pg_temp.id('dona2'), 'owner') ON CONFLICT DO NOTHING;
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('exmembro');
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Cliente Prova', '61900000055', pg_temp.id('cliente'));
  FOREACH q IN ARRAY ARRAY['ana', 'bia'] LOOP
    INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, initcap(q) || ' Prova', pg_temp.id(q)) RETURNING id INTO v;
    INSERT INTO ids VALUES ('p:' || q, v);
  END LOOP;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Inativa Prova', false) RETURNING id INTO v; INSERT INTO ids VALUES ('p:inativa', v);
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja2, 'De Fora') RETURNING id INTO v; INSERT INTO ids VALUES ('p:fora', v);
END $$;

-- 1) os papéis, e as portas antigas fechadas
DO $$
DECLARE q text; c uuid := pg_temp.comissao('p:ana', 60);
BEGIN
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'ana', 'bia', 'cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não paga', pg_temp.paga(q, 6000, 0, 'pix', ARRAY[c]), '42501:forbidden');
    PERFORM pg_temp.igual(q || ' não vê o total', pg_temp.pagas(q), '42501:forbidden');
  END LOOP;
  PERFORM pg_temp.igual('sem conta e servidor não chamam', (SELECT string_agg(has_function_privilege(r, f, 'EXECUTE')::text, ',') FROM unnest(ARRAY['anon', 'service_role']) AS r,
    unnest(ARRAY['public.brizu_pagar_comissoes(uuid,uuid,bigint,bigint,bigint,uuid,bigint,text,timestamptz,uuid[])', 'public.brizu_comissoes_pagas(uuid)']) AS f), 'false,false,false,false');
  -- por elas a comissão constaria paga sem despesa
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'ana', 'bia', 'cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' na tela antiga: nada pago, e recarregar',
      pg_temp.tenta(q, format('SELECT status FROM public.dz23_pay_commissions(ARRAY[%L]::uuid[])', c)) || '|' ||
      pg_temp.tenta(q, format('SELECT public.brizu_comissoes_pagar_todas(%L, %L, now(), 1, 6000)::text', pg_temp.id('loja'), pg_temp.id('p:ana'))),
      'P0001:O jeito de pagar comissões mudou, e nada foi pago. Recarregue a página e pague de novo.|P0001:O jeito de pagar comissões mudou, e nada foi pago. Recarregue a página e pague de novo.');
    PERFORM pg_temp.igual(q || ' não chama as de dentro',
      left(pg_temp.tenta(q, format('SELECT status FROM private.dz23_pay_commissions(ARRAY[%L]::uuid[])', c)), 23) || '|' ||
      left(pg_temp.tenta(q, format('SELECT private.brizu_comissoes_pagar_todas(%L, %L, now(), 1, 6000)::text', pg_temp.id('loja'), pg_temp.id('p:ana'))), 23) || '|' ||
      left(pg_temp.tenta(q, format('SELECT public.brizu_pagar_comissoes_com_adiantamento(%L, %L, 1, 6000, 0, 0, now())::text', pg_temp.id('loja'), pg_temp.id('p:ana'))), 23),
      '42501:permission denied|42501:permission denied|42501:permission denied');
  END LOOP;
  PERFORM pg_temp.igual('nem o servidor', (SELECT count(*)::text FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r,
    unnest(ARRAY['private.dz23_pay_commissions(uuid[])', 'private.brizu_comissoes_pagar_todas(uuid,uuid,timestamptz,bigint,bigint)',
                 'public.brizu_pagar_comissoes_com_adiantamento(uuid,uuid,bigint,bigint,bigint,bigint,timestamptz,uuid[])']) AS f WHERE has_function_privilege(r, f, 'EXECUTE')), '0');
  PERFORM pg_temp.igual('ninguém lê a tabela', left(pg_temp.tenta('dona', 'SELECT count(*)::text FROM private.brizu_pagamentos_de_comissao'), 5), '42501');
  PERFORM pg_temp.igual('nada pago, nada lançado', (SELECT status FROM public.commissions WHERE id = c) || '|' || pg_temp.livro(), 'pending|vazio');
END $$;

-- 2) a forma e o caixa
DO $$
DECLARE c uuid := (SELECT id FROM public.commissions WHERE shop_id = pg_temp.id('loja')); v_chave uuid := gen_random_uuid(); d uuid;
BEGIN
  PERFORM pg_temp.igual('forma', concat_ws('|', pg_temp.paga('dona', 6000, 0, NULL, ARRAY[c]), pg_temp.paga('dona', 6000, 0, 'credit', ARRAY[c]), pg_temp.paga('dona', 6000, 6000, 'pix', ARRAY[c], _saldo => 6000)),
    'FORMA_INVALIDA|FORMA_INVALIDA|FORMA_INVALIDA');
  PERFORM pg_temp.igual('dinheiro sem caixa aberto', pg_temp.paga('dona', 6000, 0, 'cash', ARRAY[c]), 'CAIXA_FECHADO');
  PERFORM pg_temp.igual('nada mudou', (SELECT status FROM public.commissions WHERE id = c) || '|' || pg_temp.livro(), 'pending|vazio');
  PERFORM pg_temp.abre_caixa(50000);
  PERFORM pg_temp.igual('a conta mudou: nem paga nem lança', pg_temp.paga('dona', 6001, 0, 'cash', ARRAY[c]) || '|' || pg_temp.livro() || '|' || pg_temp.gaveta(), 'P0001:comissoes_mudaram|vazio|50000');
  PERFORM pg_temp.igual('em dinheiro', pg_temp.paga('dona', 6000, 0, 'cash', ARRAY[c], v_chave), 'ok:6000');
  PERFORM pg_temp.igual('uma despesa, e a gaveta desce', pg_temp.livro() || '|' || pg_temp.gaveta(), 'Comissões:expense:6000:cash:t|44000');
  PERFORM pg_temp.igual('a mesma chave', pg_temp.paga('dona', 6000, 0, 'cash', ARRAY[c], v_chave) || '|' || pg_temp.livro() || '|' || pg_temp.gaveta(), 'ok:repetida:6000|Comissões:expense:6000:cash:t|44000');
  PERFORM pg_temp.igual('a mesma chave com outra forma, outra pessoa ou outra comissão', concat_ws('|', pg_temp.paga('dona', 6000, 0, 'pix', ARRAY[c], v_chave),
    pg_temp.paga('socia', 6000, 0, 'cash', ARRAY[c], v_chave), pg_temp.paga('dona', 6000, 0, 'cash', ARRAY[gen_random_uuid()], v_chave)), 'MUDOU|MUDOU|MUDOU');
  PERFORM pg_temp.igual('outra chave, já paga', pg_temp.paga('dona', 6000, 0, 'cash', ARRAY[c]), 'P0001:comissoes_mudaram');
  d := pg_temp.comissao('p:ana', 45.5);
  PERFORM pg_temp.igual('a sócia, em Pix, não mexe na gaveta', pg_temp.paga('socia', 4550, 0, 'pix', ARRAY[d]) || '|' || pg_temp.gaveta(), 'ok:4550|44000');
  PERFORM pg_temp.igual('o lançamento é de quem pagou, no dia do estabelecimento, sem nome de ninguém', (SELECT string_agg(concat_ws(':', f.created_by = pg_temp.id('socia'), f.entry_date = private.brizu_dia_da_loja(f.shop_id, now()), f.description), ',')
    FROM public.finance_entries AS f WHERE f.shop_id = pg_temp.id('loja') AND f.amount_cents = 4550), 't:t:Pagamento de comissões');
END $$;

-- 3) com adiantamento: a despesa é cheia, e do caixa sai só a diferença
DO $$
DECLARE c uuid := pg_temp.comissao('p:ana', 100); d uuid := pg_temp.comissao('p:ana', 30); v_sessao uuid;
BEGIN
  PERFORM pg_temp.igual('adiantamento de R$ 70 em dinheiro', pg_temp.code('dona', format('public.brizu_dar_adiantamento(%L, %L, 7000, ''cash'', gen_random_uuid())', pg_temp.id('loja'), pg_temp.id('p:ana'))) || '|' || pg_temp.gaveta(), 'ok|37000');
  PERFORM pg_temp.igual('R$ 100, desconta 40, entrega 60', pg_temp.paga('dona', 10000, 4000, 'cash', ARRAY[c], _saldo => 7000) || '|' || pg_temp.gaveta(), 'ok:6000|31000');
  PERFORM pg_temp.igual('o adiantamento cobre tudo: sem forma e sem caixa', pg_temp.paga('dona', 3000, 3000, NULL, ARRAY[d], _saldo => 3000) || '|' || pg_temp.gaveta(), 'ok:0|31000');
  PERFORM pg_temp.igual('no livro, as cheias', pg_temp.livro(), 'Comissões:expense:3000:-:t,Comissões:expense:4550:pix:t,Comissões:expense:6000:cash:t,Comissões:expense:10000:cash:t');
  -- no fechamento, só depois de contar
  SELECT s.id INTO v_sessao FROM public.cash_register_sessions AS s WHERE s.shop_id = pg_temp.id('loja') AND s.status = 'open';
  PERFORM pg_temp.igual('antes de contar', pg_temp.tenta('recepcao', format('SELECT public.brizu_adiantamentos_no_caixa(%L)::text', v_sessao)), '42501:conte_primeiro');
  PERFORM pg_temp.igual('conta', pg_temp.tenta('recepcao', format('SELECT public.brizu_contar_caixa(%L, 31000) ->> ''esperado_cents''', v_sessao)), '31000');
  PERFORM pg_temp.igual('as duas linhas', pg_temp.tenta('recepcao', format('SELECT concat_ws('':'', r->>''saiu_cents'', r->>''voltou_cents'', r->>''comissoes_cents'') FROM public.brizu_adiantamentos_no_caixa(%L) AS r', v_sessao)), '7000:0:12000');
  PERFORM pg_temp.igual('fecha certo', pg_temp.fecha_caixa(), 'true:31000');
END $$;

-- 4) o total do mês, o que foi pago antes da migração e o que foi lançado à mão
DO $$
DECLARE v_mes timestamptz := date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
BEGIN
  PERFORM pg_temp.igual('neste mês', pg_temp.pagas('dona'), '23550:0:0:0:0:0');
  -- a virada é no relógio do estabelecimento: um segundo antes da meia-noite é do mês anterior
  INSERT INTO public.commissions (shop_id, professional_id, amount, status, paid_at)
  VALUES (pg_temp.id('loja'), pg_temp.id('p:bia'), 20, 'paid', v_mes), (pg_temp.id('loja'), pg_temp.id('p:bia'), 7, 'paid', v_mes - interval '1 second'),
         (pg_temp.id('loja'), pg_temp.id('p:bia'), 900, 'pending', NULL);
  PERFORM pg_temp.igual('pagas antes: contam no total, sem despesa', pg_temp.pagas('socia'), '25550:2000:700:700:0:0');
  PERFORM pg_temp.igual('e nada foi lançado por elas', (SELECT sum(amount_cents)::text FROM public.finance_entries WHERE shop_id = pg_temp.id('loja')), '23550');
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, description) VALUES
    (pg_temp.id('loja'), 'expense', 1100, 'comissão da Bia'), (pg_temp.id('loja'), 'expense', 5000, 'Aluguel'), (pg_temp.id('loja'), 'income', 900, 'comissões do parceiro');
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, category_id) VALUES (pg_temp.id('loja'), 'expense', 300, private.brizu_categoria_do_livro(pg_temp.id('loja'), 'Comissões', 'expense', '#a855f7'));
  PERFORM pg_temp.igual('as lançadas à mão, pelo nome ou pela categoria', pg_temp.pagas('dona'), '25550:2000:700:700:2:1400');
  PERFORM pg_temp.igual('o Financeiro soma as despesas', pg_temp.tenta('dona', format('SELECT public.brizu_financeiro_do_mes(%L) ->> ''despesas_centavos''', pg_temp.id('loja'))), '29950');
END $$;

-- 5) suspenso não paga; apagar o estabelecimento leva tudo
DO $$
DECLARE c uuid := pg_temp.comissao('p:ana', 10);
BEGIN
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('suspenso', pg_temp.paga('dona', 1000, 0, 'pix', ARRAY[c]), '42501:shop_is_read_only');
  UPDATE public.shops SET suspensa_em = NULL WHERE id = pg_temp.id('loja');
  DELETE FROM public.shops WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('apagado', (SELECT count(*)::text FROM private.brizu_pagamentos_de_comissao WHERE shop_id = pg_temp.id('loja')), '0');
END $$;

ROLLBACK;
