-- Adiantamento do profissional (migração 20261124003547), pela API de verdade (roda como supabase_admin; ver scripts/test-db-local.mjs).
--   só a dona e a sócia dão, cancelam, descontam e veem os da equipe; cada profissional vê só os próprios; o resto, nada;
--   nenhuma resposta muda conforme o dinheiro que há no caixa; quem confere o caixa só vê o adiantamento depois de contar;
--   o desconto nunca passa do adiantamento nem da comissão, sai uma vez, e a comissão consta paga pelo valor cheio;
--   o que não vai sair de comissão se encerra: devolvido (em dinheiro, entra no caixa) ou sem receber (nada entra);
--   cancelar devolve ao caixa aberto agora; o adiantamento não é despesa; quem sai com saldo continua visível para a dona.
-- As corridas estão em tests/sql/caixa-concorrencia.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

-- quem roda precisa poder trocar de sessão (supabase_admin). Sem isso, a prova para aqui: pg_temp.tenta guardaria a recusa, e a
-- gaveta pareceria errada
SET LOCAL SESSION AUTHORIZATION authenticator;
RESET SESSION AUTHORIZATION;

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
CREATE FUNCTION pg_temp.da_adiantamento(_quem text, _prof text, _valor integer, _forma text, _chave uuid DEFAULT gen_random_uuid()) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.code(_quem, format('public.brizu_dar_adiantamento(%L, %L, %L, %L, %L)', pg_temp.id('loja'), pg_temp.id(_prof), _valor, _forma, _chave))
$f$;
-- o adiantamento mais novo da pessoa
CREATE FUNCTION pg_temp.ultimo(_prof text) RETURNS uuid LANGUAGE sql VOLATILE AS $f$
  SELECT v.id FROM private.brizu_adiantamentos AS v WHERE v.shop_id = pg_temp.id('loja') AND v.profissional_id = pg_temp.id(_prof) ORDER BY v.dado_em DESC, v.id LIMIT 1
$f$;
CREATE FUNCTION pg_temp.cancela(_quem text, _adiantamento uuid, _motivo text DEFAULT 'prova') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.code(_quem, format('public.brizu_cancelar_adiantamento(%L, %L)', _adiantamento, _motivo))
$f$;
CREATE FUNCTION pg_temp.comissao(_prof text, _reais numeric) RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO public.commissions (shop_id, professional_id, amount, status, created_at)
  VALUES (pg_temp.id('loja'), pg_temp.id(_prof), _reais, 'pending', now() - interval '1 hour') RETURNING id
$f$;
-- resposta:a entregar. A forma é Pix quando sobra o que entregar
CREATE FUNCTION pg_temp.paga(_quem text, _prof text, _qtd integer, _total integer, _saldo integer, _desconto integer, _ids uuid[] DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT concat_ws('':'', coalesce(r->>''code'', ''ok''), r->>''a_entregar_cents'')
    FROM public.brizu_pagar_comissoes(%L, %L, %L, %L, %L, gen_random_uuid(), %L, %L, %L, %L) AS r',
    pg_temp.id('loja'), pg_temp.id(_prof), _qtd, _total, _desconto, _saldo, CASE WHEN _total <> _desconto THEN 'pix' END, CASE WHEN _ids IS NULL THEN now() END, _ids))
$f$;
CREATE FUNCTION pg_temp.encerra(_quem text, _prof text, _tipo text, _forma text, _valor integer, _saldo integer, _motivo text DEFAULT 'acerto') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.code(_quem, format('public.brizu_encerrar_adiantamento(%L, %L, %L, %L, %L, %L, %L)', pg_temp.id('loja'), pg_temp.id(_prof), _tipo, _valor, _saldo, _motivo, _forma))
$f$;
-- plpgsql: em SQL ela seria embutida na instrução de quem chama, e leria o saldo de antes do que a mesma instrução fez
CREATE FUNCTION pg_temp.saldo(_prof text) RETURNS text LANGUAGE plpgsql AS $f$ BEGIN RETURN private.brizu_saldo_de_adiantamento(pg_temp.id('loja'), pg_temp.id(_prof)); END $f$;
-- o que a tela da dona soma em "Adiantamentos não cobrados"
CREATE FUNCTION pg_temp.nao_cobrado(_prof text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta('dona', format('SELECT p->>''nao_cobrado_cents'' FROM jsonb_array_elements(public.brizu_adiantamentos_da_equipe(%L)) AS p WHERE p->>''profissional_id'' = %L',
    pg_temp.id('loja'), pg_temp.id(_prof)))
$f$;
-- nome:na equipe:saldo:pendente:adiantamentos:baixas, de quem tem adiantamento
CREATE FUNCTION pg_temp.equipe(_quem text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT coalesce(string_agg(concat_ws('':'', p->>''nome'', p->>''na_equipe'', p->>''saldo_cents'', p->>''pendente_cents'',
      jsonb_array_length(p->''adiantamentos''), jsonb_array_length(p->''baixas'')), '','' ORDER BY p->>''nome''), ''nada'')
    FROM jsonb_array_elements(public.brizu_adiantamentos_da_equipe(%L)) AS p WHERE jsonb_array_length(p->''adiantamentos'') > 0', pg_temp.id('loja')))
$f$;
CREATE FUNCTION pg_temp.meus(_quem text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT concat_ws('':'', r->>''saldo_cents'', jsonb_array_length(r->''adiantamentos''), jsonb_array_length(r->''baixas''))
    FROM public.brizu_meus_adiantamentos(%L) AS r', pg_temp.id('loja')))
$f$;

DO $$
DECLARE v_loja uuid; v_loja2 uuid; q text; v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'ana', 'bia', 'cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    INSERT INTO ids VALUES (q, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(q), 'prova-adiantamento-' || pg_temp.id(q) || '@teste.invalid', now());
    INSERT INTO public.profiles (id, full_name) VALUES (pg_temp.id(q), 'Prova ' || q) ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  END LOOP;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (pg_temp.id('dona'), 'Prova Adiantamento', 'prova-adiantamento-' || replace(pg_temp.id('dona')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}') RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, trial_ends_at, timezone, ramos)
  VALUES (pg_temp.id('dona2'), 'Prova Adiantamento 2', 'prova-adiantamento-' || replace(pg_temp.id('dona2')::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo', '{barbearia}') RETURNING id INTO v_loja2;
  INSERT INTO ids VALUES ('loja', v_loja), ('loja2', v_loja2);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'), (v_loja, pg_temp.id('gerente'), 'manager'),
         (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('ana'), 'professional'), (v_loja, pg_temp.id('bia'), 'professional'),
         (v_loja, pg_temp.id('exmembro'), 'professional'), (v_loja2, pg_temp.id('dona2'), 'owner') ON CONFLICT DO NOTHING;
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('exmembro');
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES (v_loja, 'Cliente Prova', '61900000047', pg_temp.id('cliente'));
  FOREACH q IN ARRAY ARRAY['ana', 'bia'] LOOP
    INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, initcap(q) || ' Prova', pg_temp.id(q)) RETURNING id INTO v;
    INSERT INTO ids VALUES ('p:' || q, v);
  END LOOP;
  INSERT INTO public.professionals (shop_id, name, active) VALUES (v_loja, 'Inativa Prova', false) RETURNING id INTO v; INSERT INTO ids VALUES ('p:inativa', v);
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja2, 'De Fora') RETURNING id INTO v; INSERT INTO ids VALUES ('p:fora', v);
END $$;

-- 1) nenhuma resposta depende do dinheiro que há no caixa: zerado, menor, igual e maior que o adiantamento
DO $$
DECLARE v_troco integer; v_todas text[] := '{}'; v_resposta text;
BEGIN
  FOREACH v_troco IN ARRAY ARRAY[0, 9999, 10000, 50000] LOOP
    PERFORM pg_temp.abre_caixa(v_troco);
    v_resposta := pg_temp.tenta('dona', format('SELECT public.brizu_dar_adiantamento(%L, %L, 10000, ''cash'', gen_random_uuid())::text', pg_temp.id('loja'), pg_temp.id('p:ana')));
    v_todas := v_todas || v_resposta;
    PERFORM pg_temp.igual('a gaveta desce o adiantamento, com troco ' || v_troco, pg_temp.gaveta(), (v_troco - 10000)::text);
    v_resposta := pg_temp.tenta('dona', format('SELECT public.brizu_cancelar_adiantamento(%L, ''prova'')::text', pg_temp.ultimo('p:ana')));
    v_todas := v_todas || v_resposta;
    PERFORM pg_temp.igual('e volta', pg_temp.gaveta(), v_troco::text);
    PERFORM pg_temp.igual('o caixa fecha', left(pg_temp.fecha_caixa(), 4), 'true');
  END LOOP;
  PERFORM pg_temp.igual('a mesma resposta nos quatro caixas', (SELECT count(DISTINCT x) || ':' || min(x) FROM unnest(v_todas) AS x), '1:{"ok": true, "repetida": false}');
  PERFORM pg_temp.igual('os quatro cancelados não deixam saldo', pg_temp.saldo('p:ana'), '0');
END $$;

-- 2) dar: caixa fechado, o que não vale, e dois toques
DO $$
DECLARE v_chave uuid := gen_random_uuid();
BEGIN
  PERFORM pg_temp.igual('em dinheiro, sem caixa', pg_temp.da_adiantamento('dona', 'p:ana', 10000, 'cash'), 'CAIXA_FECHADO');
  PERFORM pg_temp.igual('em Pix, sem caixa', pg_temp.da_adiantamento('dona', 'p:bia', 3000, 'pix'), 'ok');
  PERFORM pg_temp.abre_caixa(50000);
  PERFORM pg_temp.igual('Pix não mexe na gaveta', pg_temp.da_adiantamento('socia', 'p:bia', 2000, 'other') || '|' || pg_temp.gaveta(), 'ok|50000');
  PERFORM pg_temp.igual('forma', pg_temp.da_adiantamento('dona', 'p:ana', 100, 'credit') || '|' || pg_temp.da_adiantamento('dona', 'p:ana', 100, NULL), 'FORMA_INVALIDA|FORMA_INVALIDA');
  PERFORM pg_temp.igual('valor', concat_ws('|', pg_temp.da_adiantamento('dona', 'p:ana', 0, 'cash'), pg_temp.da_adiantamento('dona', 'p:ana', -1, 'cash'), pg_temp.da_adiantamento('dona', 'p:ana', NULL, 'cash'), pg_temp.da_adiantamento('dona', 'p:ana', 10000001, 'cash')),
    'VALOR_INVALIDO|VALOR_INVALIDO|VALOR_INVALIDO|VALOR_INVALIDO');
  PERFORM pg_temp.igual('de outro estabelecimento, inativa ou ninguém', concat_ws('|', pg_temp.da_adiantamento('dona', 'p:fora', 100, 'cash'), pg_temp.da_adiantamento('dona', 'p:inativa', 100, 'cash'), pg_temp.da_adiantamento('dona', 'p:ninguem', 100, 'cash')),
    'PROFISSIONAL_INVALIDO|PROFISSIONAL_INVALIDO|PROFISSIONAL_INVALIDO');
  PERFORM pg_temp.igual('dá', pg_temp.da_adiantamento('dona', 'p:ana', 10000, 'cash', v_chave), 'ok');
  PERFORM pg_temp.igual('dois toques', pg_temp.da_adiantamento('dona', 'p:ana', 10000, 'cash', v_chave) || '|' || pg_temp.saldo('p:ana') || '|' || pg_temp.gaveta(), 'ok:repetida|10000|40000');
  PERFORM pg_temp.igual('a mesma chave com outro valor', pg_temp.da_adiantamento('dona', 'p:ana', 20000, 'cash', v_chave), 'MUDOU');
  PERFORM pg_temp.igual('não é despesa', (SELECT count(*)::text FROM public.finance_entries WHERE shop_id = pg_temp.id('loja')), '0');
  PERFORM pg_temp.igual('nem movimento avulso do caixa', (SELECT count(*)::text FROM public.cash_movements WHERE shop_id = pg_temp.id('loja')), '0');
END $$;

-- 3) os papéis
DO $$
DECLARE q text; v_adiantamento uuid := pg_temp.ultimo('p:ana'); v_sessao uuid;
BEGIN
  SELECT s.id INTO v_sessao FROM public.cash_register_sessions AS s WHERE s.shop_id = pg_temp.id('loja') AND s.status = 'open';
  PERFORM pg_temp.comissao('p:ana', 60);
  PERFORM pg_temp.igual('a dona vê', pg_temp.equipe('dona'), 'Ana Prova:true:10000:6000:5:0,Bia Prova:true:5000:0:2:0');
  PERFORM pg_temp.igual('a sócia vê', pg_temp.equipe('socia'), pg_temp.equipe('dona'));
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'ana', 'bia', 'cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não dá', pg_temp.da_adiantamento(q, 'p:ana', 100, 'pix'), '42501:forbidden');
    PERFORM pg_temp.igual(q || ' não cancela', pg_temp.cancela(q, v_adiantamento), '42501:forbidden');
    PERFORM pg_temp.igual(q || ' não paga', pg_temp.paga(q, 'p:ana', 1, 6000, 10000, 6000), '42501:forbidden');
    PERFORM pg_temp.igual(q || ' não encerra', pg_temp.encerra(q, 'p:ana', 'sem_receber', NULL, 10000, 10000), '42501:forbidden');
    PERFORM pg_temp.igual(q || ' não vê os da equipe', pg_temp.equipe(q), '42501:forbidden');
  END LOOP;
  PERFORM pg_temp.igual('a Ana vê os próprios', pg_temp.meus('ana'), '10000:5:0');
  PERFORM pg_temp.igual('a Bia vê os próprios', pg_temp.meus('bia'), '5000:2:0');
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao'] LOOP
    PERFORM pg_temp.igual(q || ' não atende: nenhum próprio', pg_temp.meus(q), '0:0:0');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não lê', pg_temp.meus(q), '42501:forbidden');
  END LOOP;
  -- quem confere o caixa, inclusive a dona, só vê depois de contar
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao'] LOOP
    PERFORM pg_temp.igual(q || ' antes de contar', pg_temp.tenta(q, format('SELECT public.brizu_adiantamentos_no_caixa(%L)::text', v_sessao)), '42501:conte_primeiro');
    PERFORM pg_temp.igual(q || ' conta', pg_temp.tenta(q, format('SELECT public.brizu_contar_caixa(%L, 40000) ->> ''esperado_cents''', v_sessao)), '40000');
    PERFORM pg_temp.igual(q || ' depois de contar', pg_temp.tenta(q, format('SELECT (r->>''saiu_cents'') || '':'' || (r->>''voltou_cents'') FROM public.brizu_adiantamentos_no_caixa(%L) AS r', v_sessao)), '10000:0');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['ana', 'cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não vê o caixa', pg_temp.tenta(q, format('SELECT public.brizu_adiantamentos_no_caixa(%L)::text', v_sessao)), '42501:forbidden');
  END LOOP;
  PERFORM pg_temp.igual('sem conta e servidor não chamam', (SELECT string_agg(has_function_privilege(r, f, 'EXECUTE')::text, ',') FROM unnest(ARRAY['anon', 'service_role']) AS r, unnest(ARRAY['public.brizu_meus_adiantamentos(uuid)', 'public.brizu_adiantamentos_da_equipe(uuid)', 'public.brizu_adiantamentos_no_caixa(uuid)']) AS f), 'false,false,false,false,false,false');
  PERFORM pg_temp.igual('ninguém lê as tabelas', left(pg_temp.tenta('dona', 'SELECT count(*)::text FROM private.brizu_adiantamentos'), 5) || left(pg_temp.tenta('dona', 'SELECT count(*)::text FROM private.brizu_baixas_de_adiantamento'), 5), '4250142501');
END $$;

-- 4) descontar: até a comissão, o resto passa adiante, e a conta que mudou não paga nada
DO $$
DECLARE v_c uuid; v_d uuid;
BEGIN
  PERFORM pg_temp.igual('mais que a comissão', pg_temp.paga('dona', 'p:ana', 1, 6000, 10000, 6001), '22023:adiantamento: pagamento inválido');
  PERFORM pg_temp.igual('negativo', pg_temp.paga('dona', 'p:ana', 1, 6000, 10000, -1), '22023:adiantamento: pagamento inválido');
  PERFORM pg_temp.igual('o saldo que a tela mostrou mudou', pg_temp.paga('dona', 'p:ana', 1, 6000, 9000, 6000), 'P0001:adiantamento_mudou');
  PERFORM pg_temp.igual('a comissão mudou', pg_temp.paga('dona', 'p:ana', 1, 7000, 10000, 6000), 'P0001:comissoes_mudaram');
  PERFORM pg_temp.igual('nada foi pago', (SELECT count(*)::text FROM public.commissions WHERE shop_id = pg_temp.id('loja') AND status = 'paid') || '|' || pg_temp.saldo('p:ana'), '0|10000');
  PERFORM pg_temp.igual('R$ 60 de comissão, adiantamento de R$ 100: entrega zero', pg_temp.paga('dona', 'p:ana', 1, 6000, 10000, 6000), 'ok:0');
  PERFORM pg_temp.igual('sobram R$ 40', pg_temp.saldo('p:ana'), '4000');
  PERFORM pg_temp.igual('a comissão consta paga pelo valor cheio', (SELECT status || ':' || amount FROM public.commissions WHERE shop_id = pg_temp.id('loja')), 'paid:60');
  PERFORM pg_temp.igual('o desconto não mexe na gaveta; no livro, só a comissão cheia', pg_temp.gaveta() || '|' || (SELECT string_agg(f.kind || f.amount_cents, ',') FROM public.finance_entries AS f WHERE f.shop_id = pg_temp.id('loja')), '40000|expense6000');
  PERFORM pg_temp.igual('o mesmo pagamento de novo', pg_temp.paga('dona', 'p:ana', 1, 6000, 10000, 6000), 'P0001:adiantamento_mudou');
  -- adiantamento com desconto não se cancela; o dado depois, sim
  PERFORM pg_temp.igual('já descontado em parte', pg_temp.cancela('dona', pg_temp.ultimo('p:ana')), 'JA_ACERTADO');
  PERFORM pg_temp.igual('outro adiantamento', pg_temp.da_adiantamento('dona', 'p:ana', 1500, 'cash') || '|' || pg_temp.gaveta(), 'ok|38500');
  PERFORM pg_temp.igual('o novo cancela', pg_temp.cancela('dona', pg_temp.ultimo('p:ana'), 'valor errado') || '|' || pg_temp.gaveta() || '|' || pg_temp.saldo('p:ana'), 'ok|40000|4000');
  PERFORM pg_temp.igual('cancelar de novo', pg_temp.cancela('dona', pg_temp.ultimo('p:ana'), 'valor errado') || '|' || pg_temp.cancela('socia', pg_temp.ultimo('p:ana')) || '|' || pg_temp.gaveta(), 'ok:repetida|JA_CANCELADO|40000');
  -- uma só, com a dona diminuindo o desconto; e a já paga não desconta outra vez
  v_c := pg_temp.comissao('p:ana', 30); v_d := pg_temp.comissao('p:ana', 50);
  PERFORM pg_temp.igual('uma das duas, desconto menor', pg_temp.paga('dona', 'p:ana', 1, 3000, 4000, 1000, ARRAY[v_c]), 'ok:2000');
  PERFORM pg_temp.igual('a já paga não paga nem desconta', pg_temp.paga('dona', 'p:ana', 1, 3000, 3000, 1000, ARRAY[v_c]) || '|' || pg_temp.saldo('p:ana'), 'P0001:comissoes_mudaram|3000');
  PERFORM pg_temp.igual('a comissão de outra pessoa', pg_temp.paga('dona', 'p:bia', 1, 5000, 5000, 1000, ARRAY[v_d]), 'P0001:comissoes_mudaram');
  PERFORM pg_temp.igual('sem desconto nenhum', pg_temp.paga('dona', 'p:ana', 1, 5000, 3000, 0, ARRAY[v_d]) || '|' || pg_temp.saldo('p:ana'), 'ok:5000|3000');
  -- a tela que não conseguiu ler os adiantamentos paga sem desconto, e só sem desconto
  v_c := pg_temp.comissao('p:ana', 20);
  PERFORM pg_temp.igual('sem o saldo', pg_temp.paga('dona', 'p:ana', 1, 2000, NULL, 1, ARRAY[v_c]) || '|' || pg_temp.paga('dona', 'p:ana', 1, 2000, NULL, 0, ARRAY[v_c]) || '|' || pg_temp.saldo('p:ana'), '22023:comissoes: pagamento inválido|ok:2000|3000');
  PERFORM pg_temp.igual('a Ana vê a mesma conta', pg_temp.meus('ana'), '3000:6:2');
END $$;

-- 5) o caixa fecha com o adiantamento na conta; o cancelado depois volta ao caixa aberto agora, e o fechado não muda
DO $$
DECLARE v_antigo uuid; v_adiantamento uuid;
BEGIN
  SELECT s.id INTO v_antigo FROM public.cash_register_sessions AS s WHERE s.shop_id = pg_temp.id('loja') AND s.status = 'open';
  PERFORM pg_temp.igual('adiantamento da Bia', pg_temp.da_adiantamento('dona', 'p:bia', 5000, 'cash'), 'ok');
  v_adiantamento := pg_temp.ultimo('p:bia');
  PERFORM pg_temp.igual('fecha', pg_temp.fecha_caixa(), 'true:35000');
  PERFORM pg_temp.igual('motivo', pg_temp.cancela('dona', v_adiantamento, '  ') || '|' || pg_temp.cancela('dona', v_adiantamento, repeat('x', 301)), 'MOTIVO_INVALIDO|MOTIVO_INVALIDO');
  PERFORM pg_temp.igual('sem caixa aberto', pg_temp.cancela('dona', v_adiantamento), 'CAIXA_FECHADO');
  PERFORM pg_temp.abre_caixa(1000);
  PERFORM pg_temp.igual('volta ao de agora', pg_temp.cancela('dona', v_adiantamento) || '|' || pg_temp.gaveta() || '|' || private.brizu_esperado_do_caixa(v_antigo), 'ok|6000|35000');
END $$;

-- 6) os dados da pessoa, a saída com saldo e a conta excluída
DO $$
DECLARE v_dela jsonb; v_recepcao jsonb; v_sessao uuid;
BEGIN
  SET LOCAL ROLE service_role;
  v_dela := public.exportar_dados_do_titular(pg_temp.id('ana'), '203.0.113.9', 'teste/1.0');
  v_recepcao := public.exportar_dados_do_titular(pg_temp.id('recepcao'), '203.0.113.9', 'teste/1.0');
  RESET ROLE;
  PERFORM pg_temp.igual('leva os próprios', (SELECT string_agg(t || ':' || n, ',' ORDER BY t) FROM (SELECT x->>'tipo' AS t, count(*) AS n FROM jsonb_path_query(v_dela, '$.**.adiantamentos_do_profissional[*]') AS x GROUP BY 1) AS y), 'adiantamento:6,desconto:2');
  PERFORM pg_temp.igual('com a explicação', (v_dela::text LIKE '%os seus adiantamentos%')::text, 'true');
  PERFORM pg_temp.igual('a recepção não leva os de ninguém', (SELECT count(*)::text FROM jsonb_path_query(v_recepcao, '$.**.adiantamentos_do_profissional[*]') AS x), '0');
  UPDATE public.professionals SET active = false WHERE id = pg_temp.id('p:bia');
  DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('bia');
  PERFORM pg_temp.igual('quem saiu com saldo continua à vista da dona', (pg_temp.equipe('dona') LIKE '%Bia Prova:false:5000:%')::text, 'true');
  PERFORM pg_temp.igual('e não ganha adiantamento novo', pg_temp.da_adiantamento('dona', 'p:bia', 100, 'pix'), 'PROFISSIONAL_INVALIDO');
  -- 6b) encerrar o que falta, de quem saiu. O caixa aberto tem R$ 60
  PERFORM pg_temp.igual('o que não vale', concat_ws('|', pg_temp.encerra('dona', 'p:bia', 'devolvido', 'cash', 5001, 5000), pg_temp.encerra('dona', 'p:bia', 'devolvido', 'cash', 0, 5000),
    pg_temp.encerra('dona', 'p:bia', 'devolvido', NULL, 100, 5000), pg_temp.encerra('dona', 'p:bia', 'devolvido', 'pix', 100, 5000), pg_temp.encerra('dona', 'p:bia', 'comissao', NULL, 5000, 5000),
    pg_temp.encerra('dona', 'p:bia', 'sem_receber', NULL, 4999, 5000), pg_temp.encerra('dona', 'p:bia', 'sem_receber', 'cash', 5000, 5000), pg_temp.encerra('dona', 'p:bia', NULL, NULL, NULL, NULL)),
    'VALOR_INVALIDO|VALOR_INVALIDO|VALOR_INVALIDO|VALOR_INVALIDO|VALOR_INVALIDO|VALOR_INVALIDO|VALOR_INVALIDO|VALOR_INVALIDO');
  PERFORM pg_temp.igual('sem motivo', pg_temp.encerra('dona', 'p:bia', 'devolvido', 'cash', 100, 5000, ' ') || '|' || pg_temp.encerra('dona', 'p:bia', 'devolvido', 'cash', 100, 5000, repeat('x', 301)), 'MOTIVO_INVALIDO|MOTIVO_INVALIDO');
  PERFORM pg_temp.igual('saldo velho', pg_temp.encerra('dona', 'p:bia', 'devolvido', 'cash', 100, 5100), 'SALDO_MUDOU');
  PERFORM pg_temp.igual('nada mudou', pg_temp.saldo('p:bia') || '|' || pg_temp.gaveta(), '5000|6000');
  PERFORM pg_temp.igual('a sócia recebe R$ 20 em dinheiro', pg_temp.encerra('socia', 'p:bia', 'devolvido', 'cash', 2000, 5000) || '|' || pg_temp.saldo('p:bia') || '|' || pg_temp.gaveta(), 'ok|3000|8000');
  PERFORM pg_temp.igual('dois toques', pg_temp.encerra('socia', 'p:bia', 'devolvido', 'cash', 2000, 5000) || '|' || pg_temp.gaveta(), 'SALDO_MUDOU|8000');
  PERFORM pg_temp.igual('R$ 10 por fora do caixa', pg_temp.encerra('dona', 'p:bia', 'devolvido', 'other', 1000, 3000) || '|' || pg_temp.saldo('p:bia') || '|' || pg_temp.gaveta(), 'ok|2000|8000');
  PERFORM pg_temp.igual('adiantamento já acertado não se cancela', pg_temp.cancela('dona', (SELECT v.id FROM private.brizu_adiantamentos AS v WHERE v.profissional_id = pg_temp.id('p:bia') AND v.cancelado_em IS NULL ORDER BY v.dado_em, v.id LIMIT 1)), 'JA_ACERTADO');
  SELECT s.id INTO v_sessao FROM public.cash_register_sessions AS s WHERE s.shop_id = pg_temp.id('loja') AND s.status = 'open';
  PERFORM pg_temp.igual('a dona conta', pg_temp.tenta('dona', format('SELECT public.brizu_contar_caixa(%L, 8000) ->> ''esperado_cents''', v_sessao)), '8000');
  PERFORM pg_temp.igual('e vê o que voltou', pg_temp.tenta('dona', format('SELECT (r->>''saiu_cents'') || '':'' || (r->>''voltou_cents'') FROM public.brizu_adiantamentos_no_caixa(%L) AS r', v_sessao)), '0:7000');
  PERFORM pg_temp.igual('nada deixou de ser cobrado ainda', pg_temp.nao_cobrado('p:bia'), '0');
  PERFORM pg_temp.igual('o resto, sem receber', pg_temp.encerra('dona', 'p:bia', 'sem_receber', NULL, 2000, 2000) || '|' || pg_temp.saldo('p:bia') || '|' || pg_temp.gaveta(), 'ok|0|8000');
  PERFORM pg_temp.igual('nada disso é despesa nem receita: só as comissões pagas', (SELECT count(*) || ':' || sum(f.amount_cents) FROM public.finance_entries AS f WHERE f.shop_id = pg_temp.id('loja')), '4:16000');
  PERFORM pg_temp.igual('fica quem fez e por quê', (SELECT string_agg(concat_ws(':', d.tipo, d.valor_cents, d.motivo, d.feita_por = pg_temp.id('socia')), ',' ORDER BY d.feita_em) FROM private.brizu_baixas_de_adiantamento AS d WHERE d.profissional_id = pg_temp.id('p:bia')),
    'devolvido:2000:acerto:t,devolvido:1000:acerto:f,sem_receber:2000:acerto:f');
  PERFORM pg_temp.igual('o não cobrado aparece somado, só o dela', pg_temp.nao_cobrado('p:bia') || '|' || pg_temp.nao_cobrado('p:ana'), '2000|0');
  PERFORM pg_temp.igual('nem lê mais', pg_temp.meus('bia'), '42501:forbidden');
  PERFORM private.brizu_tirar_dados_do_profissional(pg_temp.id('ana'), pg_temp.id('dona'));
  PERFORM pg_temp.igual('conta excluída: nome e motivo saem', (SELECT string_agg(DISTINCT v.profissional_nome || ':' || coalesce(v.cancelado_motivo, '-'), ',' ORDER BY v.profissional_nome || ':' || coalesce(v.cancelado_motivo, '-'))
    FROM private.brizu_adiantamentos AS v WHERE v.profissional_id = pg_temp.id('p:ana')), 'Profissional que saiu:-,Profissional que saiu:Apagado');
  PERFORM pg_temp.igual('e o valor fica, com o nome guardado para o acerto', (pg_temp.equipe('dona') LIKE '%Ana Prova:false:3000:%')::text, 'true');
  DELETE FROM public.professionals WHERE id = pg_temp.id('p:bia');
  PERFORM pg_temp.igual('cadastro apagado: a dona ainda vê', (pg_temp.equipe('dona') LIKE '%Bia Prova:false:0:%')::text, 'true');
END $$;

-- 7) suspenso não dá, não cancela e não paga; apagar o estabelecimento leva tudo
DO $$
BEGIN
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('suspenso', concat_ws('|', pg_temp.da_adiantamento('dona', 'p:ana', 100, 'pix'), pg_temp.cancela('dona', pg_temp.ultimo('p:bia')), pg_temp.paga('dona', 'p:ana', 1, 1, 3000, 1), pg_temp.encerra('dona', 'p:ana', 'sem_receber', NULL, 3000, 3000)),
    '42501:shop_is_read_only|42501:shop_is_read_only|42501:shop_is_read_only|42501:shop_is_read_only');
  UPDATE public.shops SET suspensa_em = NULL WHERE id = pg_temp.id('loja');
  DELETE FROM public.shops WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('apagado', (SELECT count(*) FROM private.brizu_adiantamentos WHERE shop_id = pg_temp.id('loja')) || ':' || (SELECT count(*) FROM private.brizu_baixas_de_adiantamento WHERE shop_id = pg_temp.id('loja')), '0:0');
END $$;

ROLLBACK;
