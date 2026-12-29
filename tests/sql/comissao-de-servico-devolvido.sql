-- Comissão de serviço devolvido (migração 20261124003559), pela API de verdade (roda como supabase_admin; ver scripts/test-db-local.mjs).
--   a pendente vai a zero e a paga vira saldo, sempre com motivo; só a dona e a sócia tiram; repetir não tira de novo; nada é descontado
--   sozinho; o desconto do que já foi despesa não é despesa outra vez, e o adiantamento comum continua fora dessa conta; a sessão de pacote
--   refeita não traz de volta a comissão tirada, e o atendimento dela não aparece como sem comissão; o profissional vê o motivo.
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
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(q), 'prova-devolve-' || pg_temp.id(q) || '@teste.invalid', now());
    INSERT INTO public.profiles (id, full_name) VALUES (pg_temp.id(q), 'Prova ' || q) ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  END LOOP;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (pg_temp.id('dona'), 'Prova Devolve', 'prova-devolve-' || replace(pg_temp.id('dona')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}') RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (pg_temp.id('dona2'), 'Prova Devolve 2', 'prova-devolve-' || replace(pg_temp.id('dona2')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}') RETURNING id INTO v_loja2;
  INSERT INTO ids VALUES ('loja', v_loja), ('loja2', v_loja2);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'), (v_loja, pg_temp.id('gerente'), 'manager'),
         (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('ana'), 'professional'), (v_loja, pg_temp.id('bia'), 'professional'),
         (v_loja, pg_temp.id('exmembro'), 'professional'), (v_loja2, pg_temp.id('dona2'), 'owner') ON CONFLICT DO NOTHING;
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('exmembro');
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Cliente Prova', '61900000059', pg_temp.id('cliente'));
  FOREACH q IN ARRAY ARRAY['ana', 'bia'] LOOP
    INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, initcap(q) || ' Prova', pg_temp.id(q)) RETURNING id INTO v;
    INSERT INTO ids VALUES ('p:' || q, v);
  END LOOP;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Inativa Prova', false) RETURNING id INTO v; INSERT INTO ids VALUES ('p:inativa', v);
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja2, 'De Fora') RETURNING id INTO v; INSERT INTO ids VALUES ('p:fora', v);
END $$;

-- lida numa função: na mesma instrução que muda a comissão, uma subconsulta veria a situação de antes
CREATE FUNCTION pg_temp.situacao(_id uuid) RETURNS text LANGUAGE sql AS $f$ SELECT status FROM public.commissions WHERE id = _id $f$;
CREATE FUNCTION pg_temp.saldo(_prof text) RETURNS text LANGUAGE plpgsql AS $f$ BEGIN RETURN private.brizu_saldo_de_adiantamento(pg_temp.id('loja'), pg_temp.id(_prof)); END $f$;
CREATE FUNCTION pg_temp.tira(_quem text, _comissao uuid, _situacao text, _valor integer, _motivo text DEFAULT 'cliente pediu o dinheiro de volta') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT concat_ws('':'', coalesce(r->>''code'', ''ok''), CASE WHEN (r->>''repetida'')::boolean THEN ''repetida'' END)
    FROM public.brizu_tirar_comissao_devolvida(%L, %L, %L, %L) AS r', _comissao, _situacao, _valor, _motivo))
$f$;
-- o que a pessoa lê da comissão: situação:motivo
CREATE FUNCTION pg_temp.na_lista(_quem text, _prof text, _comissao uuid) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT concat_ws('':'', i->>''situacao'', i#>>''{devolvida,motivo}'')
    FROM jsonb_array_elements(public.brizu_comissoes_lista(%L, %L)->''itens'') AS i WHERE i->>''id'' = %L', pg_temp.id('loja'), pg_temp.id(_prof), _comissao))
$f$;

-- 1) os papéis
DO $$
DECLARE q text; c uuid := pg_temp.comissao('p:ana', 40);
BEGIN
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'ana', 'bia', 'cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não tira', pg_temp.tira(q, c, 'pending', 4000), '42501:forbidden');
  END LOOP;
  PERFORM pg_temp.igual('sem conta e servidor não chamam', (SELECT string_agg(has_function_privilege(r, 'public.brizu_tirar_comissao_devolvida(uuid,text,bigint,text)', 'EXECUTE')::text, ',')
    FROM unnest(ARRAY['anon', 'service_role']) AS r), 'false,false');
  PERFORM pg_temp.igual('ninguém lê a tabela', left(pg_temp.tenta('dona', 'SELECT count(*)::text FROM private.brizu_comissoes_devolvidas'), 5), '42501');
  PERFORM pg_temp.igual('comissão que não existe', pg_temp.tira('dona', gen_random_uuid(), 'pending', 4000), '42501:forbidden');

  -- 2) a pendente
  PERFORM pg_temp.igual('sem motivo', pg_temp.tira('dona', c, 'pending', 4000, '  ') || '|' || pg_temp.tira('dona', c, 'pending', 4000, repeat('x', 301)), 'MOTIVO_INVALIDO|MOTIVO_INVALIDO');
  PERFORM pg_temp.igual('a tela mostrou outra coisa', pg_temp.tira('dona', c, 'paid', 4000) || '|' || pg_temp.tira('dona', c, 'pending', 3999), 'MUDOU|MUDOU');
  PERFORM pg_temp.igual('tira', pg_temp.tira('dona', c, 'pending', 4000) || '|' || pg_temp.situacao(c), 'ok|canceled');
  PERFORM pg_temp.igual('de novo', pg_temp.tira('dona', c, 'pending', 4000) || '|' || pg_temp.tira('dona', c, 'pending', 4000, 'outro') || '|' || pg_temp.tira('socia', c, 'pending', 4000), 'ok:repetida|MUDOU|MUDOU');
  PERFORM pg_temp.igual('um registro, nenhum saldo, nenhum lançamento', (SELECT count(*) || ':' || count(d.adiantamento_id) FROM private.brizu_comissoes_devolvidas AS d WHERE d.comissao_id = c)
    || '|' || pg_temp.saldo('p:ana') || '|' || pg_temp.livro(), '1:0|0|vazio');
  PERFORM pg_temp.igual('não dá mais para pagar', pg_temp.paga('dona', 4000, 0, 'pix', ARRAY[c]), 'P0001:comissoes_mudaram');
  PERFORM pg_temp.igual('a profissional vê o motivo', pg_temp.tenta('ana', format('SELECT i#>>''{devolvida,motivo}'' FROM jsonb_array_elements(public.brizu_comissoes_lista(%L)->''itens'') AS i WHERE i->>''id'' = %L', pg_temp.id('loja'), c)),
    'cliente pediu o dinheiro de volta');
END $$;

-- 3) a paga vira saldo, e o desconto não é despesa outra vez
DO $$
DECLARE c uuid := pg_temp.comissao('p:ana', 50); d uuid := pg_temp.comissao('p:ana', 40); e uuid := pg_temp.comissao('p:ana', 30); v uuid;
BEGIN
  PERFORM pg_temp.igual('paga 50', pg_temp.paga('dona', 5000, 0, 'pix', ARRAY[c]), 'ok:5000');
  PERFORM pg_temp.igual('pendente na tela, já paga', pg_temp.tira('dona', c, 'pending', 5000), 'MUDOU');
  PERFORM pg_temp.igual('vira saldo e continua paga', pg_temp.tira('socia', c, 'paid', 5000) || '|' || pg_temp.situacao(c)
    || '|' || pg_temp.saldo('p:ana'), 'ok|paid|5000');
  PERFORM pg_temp.igual('de novo não dobra', pg_temp.tira('socia', c, 'paid', 5000) || '|' || pg_temp.tira('dona', c, 'paid', 5000)
    || '|' || pg_temp.saldo('p:ana'), 'ok:repetida|JA_TIRADA|5000');
  PERFORM pg_temp.igual('a lista da dona', pg_temp.na_lista('dona', 'p:ana', c), 'paid:cliente pediu o dinheiro de volta');
  -- nada sozinho: sem desconto escolhido, a próxima sai inteira
  PERFORM pg_temp.igual('desconta 40 de 40', pg_temp.paga('dona', 4000, 4000, NULL, ARRAY[d], _saldo => 5000), 'ok:0');
  PERFORM pg_temp.igual('nenhuma despesa nova', pg_temp.livro() || '|' || pg_temp.pagas('dona'), 'Comissões:expense:5000:pix:t|5000:0:0:0:0:0');
  -- agora com um adiantamento comum depois: primeiro sai o resto da devolvida (10), depois o adiantamento (5)
  PERFORM pg_temp.igual('adiantamento comum', pg_temp.code('dona', format('public.brizu_dar_adiantamento(%L, %L, 2000, ''pix'', gen_random_uuid())', pg_temp.id('loja'), pg_temp.id('p:ana'))), 'ok');
  PERFORM pg_temp.igual('desconta 15 de 30', pg_temp.paga('dona', 3000, 1500, 'pix', ARRAY[e], _saldo => 3000), 'ok:1500');
  PERFORM pg_temp.igual('a despesa é 20: só os 10 da devolvida saem', pg_temp.livro() || '|' || pg_temp.pagas('dona'), 'Comissões:expense:2000:pix:t,Comissões:expense:5000:pix:t|7000:0:0:0:0:0');
  PERFORM pg_temp.igual('e o total diz quanto saiu dele', pg_temp.tenta('dona', format('SELECT public.brizu_comissoes_pagas(%L) #>> ''{meses,0,devolvida_cents}''', pg_temp.id('loja'))), '5000');
  PERFORM pg_temp.igual('o que ficou gravado', (SELECT string_agg(g.total_cents || ':' || g.desconto_cents || ':' || g.devolvida_cents || ':' || (g.lancamento_id IS NULL), ',' ORDER BY g.total_cents DESC)
    FROM private.brizu_pagamentos_de_comissao AS g WHERE g.shop_id = pg_temp.id('loja')), '5000:0:0:false,4000:4000:4000:true,3000:1500:1000:false');
  -- cancelar o saldo desfaz a decisão, e dá para tirar outra vez
  c := pg_temp.comissao('p:bia', 25);
  UPDATE public.commissions SET status = 'paid', paid_at = now() WHERE id = c;
  PERFORM pg_temp.igual('paga antes de virar despesa: saldo comum', pg_temp.tira('dona', c, 'paid', 2500), 'ok');
  SELECT x.id INTO v FROM private.brizu_adiantamentos AS x WHERE x.shop_id = pg_temp.id('loja') AND x.profissional_id = pg_temp.id('p:bia');
  PERFORM pg_temp.igual('fora da despesa, sem caixa', (SELECT x.forma || ':' || x.na_despesa || ':' || (x.sessao_id IS NULL) FROM private.brizu_adiantamentos AS x WHERE x.id = v), 'comissao:false:true');
  PERFORM pg_temp.igual('cancela o saldo', pg_temp.code('dona', format('public.brizu_cancelar_adiantamento(%L, ''engano'')', v)) || '|' || pg_temp.na_lista('dona', 'p:bia', c), 'ok|paid');
  PERFORM pg_temp.igual('tira outra vez', pg_temp.tira('dona', c, 'paid', 2500) || '|' || pg_temp.saldo('p:bia'), 'ok|2500');
END $$;

-- 4) a sessão de pacote refeita não traz de volta a que a dona tirou, e traz a que só foi desfeita
DO $$
DECLARE v_srv uuid; v_cli uuid; v_pac uuid; v_cp uuid; v_ap uuid; c uuid;
BEGIN
  UPDATE public.shops SET comissao_em_pacote = true WHERE id = pg_temp.id('loja');
  UPDATE public.professionals SET commission_pct = 40 WHERE id = pg_temp.id('p:ana');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.services (shop_id, name) VALUES (pg_temp.id('loja'), 'Corte Prova') RETURNING id INTO v_srv;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Cliente Prova', '+5561900000159') RETURNING id INTO v_cli;
  INSERT INTO public.service_packages (shop_id, name, total_sessions, service_ids) VALUES (pg_temp.id('loja'), 'Dois', 2, ARRAY[v_srv]) RETURNING id INTO v_pac;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions, sessions_used, price_paid_cents)
  VALUES (pg_temp.id('loja'), v_cli, v_pac, 2, 1, 20000) RETURNING id INTO v_cp;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('loja'), pg_temp.id('p:ana'), v_srv, v_cli, now() - interval '6 hours', now() - interval '5 hours', 'completed', 0) RETURNING id INTO v_ap;
  INSERT INTO ids VALUES ('da_sessao', v_ap);
  SET LOCAL session_replication_role = origin;
  PERFORM private.brizu_comissao_da_sessao(v_cp, 1, pg_temp.id('p:ana'), v_srv, v_ap);
  SELECT x.id INTO c FROM public.commissions AS x WHERE x.appointment_id = v_ap;
  UPDATE public.commissions SET status = 'canceled' WHERE id = c;
  PERFORM pg_temp.igual('só desfeita: falta comissão', (SELECT count(*)::text FROM private.brizu_atendimentos_sem_comissao(pg_temp.id('loja'), now() - interval '90 days', v_ap)), '1');
  PERFORM private.brizu_comissao_da_sessao(v_cp, 1, pg_temp.id('p:ana'), v_srv, v_ap);
  PERFORM pg_temp.igual('só desfeita: volta', (SELECT status || ':' || amount::int FROM public.commissions WHERE id = c), 'pending:40');
  PERFORM pg_temp.igual('a dona tira', pg_temp.tira('dona', c, 'pending', 4000), 'ok');
  PERFORM private.brizu_comissao_da_sessao(v_cp, 1, pg_temp.id('p:ana'), v_srv, v_ap);
  PERFORM pg_temp.igual('tirada: não volta', pg_temp.situacao(c), 'canceled');
  PERFORM pg_temp.igual('tirada: não falta comissão', (SELECT count(*)::text FROM private.brizu_atendimentos_sem_comissao(pg_temp.id('loja'), now() - interval '90 days', v_ap)), '0');
END $$;

-- 4b) o mesmo no uso do clube (20261124003486), que recria a comissão por gatilho
CREATE FUNCTION pg_temp.conclui_no_clube(_atendimento uuid, _clube uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  UPDATE public.appointments SET status = 'confirmed' WHERE id = _atendimento AND status = 'completed';
  UPDATE public.appointments SET price = 0 WHERE id = _atendimento;
  INSERT INTO private.usos_do_clube (appointment_id, subscription_id, periodo, numero, service_id, base_centavos, preco)
  SELECT a.id, _clube, 1, 1, a.service_id, 10000, 50 FROM public.appointments AS a WHERE a.id = _atendimento;
  UPDATE public.appointments SET status = 'completed' WHERE id = _atendimento;
END $f$;
DO $$
DECLARE v_clube uuid; v_ap uuid; c uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.subscriptions (shop_id, client_id, plan_name, price_cents)
  SELECT a.shop_id, a.client_id, 'Clube Prova', 10000 FROM public.appointments AS a WHERE a.id = pg_temp.id('da_sessao') RETURNING id INTO STRICT v_clube;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT a.shop_id, a.professional_id, a.service_id, a.client_id, a.starts_at - interval '1 day', a.ends_at - interval '1 day', 'confirmed', 0
    FROM public.appointments AS a WHERE a.id = pg_temp.id('da_sessao') RETURNING id INTO STRICT v_ap;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.conclui_no_clube(v_ap, v_clube);
  SELECT x.id INTO c FROM public.commissions AS x WHERE x.appointment_id = v_ap;
  PERFORM pg_temp.conclui_no_clube(v_ap, v_clube);
  PERFORM pg_temp.igual('clube só desfeito: volta', (SELECT status || ':' || amount::int FROM public.commissions WHERE id = c), 'pending:40');
  PERFORM pg_temp.igual('clube: a dona tira', pg_temp.tira('dona', c, 'pending', 4000), 'ok');
  PERFORM pg_temp.conclui_no_clube(v_ap, v_clube);
  PERFORM pg_temp.igual('clube, tirada: não volta', pg_temp.situacao(c), 'canceled');
END $$;

-- 5) suspenso não tira; o motivo sai com a conta; apagar o estabelecimento leva tudo
DO $$
DECLARE c uuid := pg_temp.comissao('p:ana', 10);
BEGIN
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('suspenso', pg_temp.tira('dona', c, 'pending', 1000), '42501:shop_is_read_only');
  UPDATE public.shops SET suspensa_em = NULL WHERE id = pg_temp.id('loja');
  PERFORM private.brizu_tirar_dados_do_profissional(pg_temp.id('ana'), pg_temp.id('ana'));
  PERFORM pg_temp.igual('motivo apagado', (SELECT string_agg(DISTINCT d.motivo, ',') FROM private.brizu_comissoes_devolvidas AS d
    JOIN public.commissions AS k ON k.id = d.comissao_id WHERE k.professional_id = pg_temp.id('p:ana')), 'Apagado');
  DELETE FROM public.shops WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('apagado', (SELECT count(*)::text FROM private.brizu_comissoes_devolvidas WHERE shop_id = pg_temp.id('loja')), '0');
END $$;

ROLLBACK;
