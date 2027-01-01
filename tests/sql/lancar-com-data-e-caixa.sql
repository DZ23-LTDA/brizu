-- Lançar com data, forma e caixa; corrigir e cancelar (migração 20261124003556), pela API de verdade (roda como supabase_admin; ver
-- scripts/test-db-local.mjs). Prova:
--   1) o dia escolhido é o que vale nos totais; data futura, antiga, valor, forma e categoria errados não entram;
--   2) pelo caixa: a gaveta muda uma vez e a despesa aparece uma vez; sem caixa, em Pix ou com outra data, nada é gravado;
--   3) a sangria que pagou uma despesa: a recepção responde e continua sem ler o livro nem o total;
--   4) repetir o pedido não lança de novo, nem depois de cancelado;
--   5) corrigir e cancelar: com motivo, com o antes e o depois; depois do caixa fechado, só categoria e descrição;
--   6) ATAQUES: receita de comanda, lançamento antigo e de outro estabelecimento não se corrigem; nenhum outro papel lança, corrige,
--      cancela ou lê o histórico; ninguém marca pela API um lançamento como feito aqui.
--   7) plano: em dia faz tudo; só vencido corrige, cancela e tira despesa do caixa aberto, mas não lança; suspenso ou bloqueado não faz nada.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

-- quem roda precisa poder trocar de sessão (supabase_admin). Sem isso a prova para aqui, em vez de seguir e culpar outra coisa
SET LOCAL SESSION AUTHORIZATION authenticator;
RESET SESSION AUTHORIZATION;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_msg text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU: %: esperado %, veio %', _msg, _esperado, coalesce(_veio, 'nulo');
  END IF;
END $f$;
-- roda o comando como a pessoa, pela API: o resultado ou o código do erro
CREATE FUNCTION pg_temp.tenta(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
    EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
    EXECUTE 'SET LOCAL ROLE authenticated';
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := SQLSTATE;
  END;
  RESET SESSION AUTHORIZATION;
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.chave(_nome text) RETURNS uuid LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO ids VALUES (_nome, gen_random_uuid()) ON CONFLICT DO NOTHING;
  RETURN pg_temp.id(_nome);
END $f$;
CREATE FUNCTION pg_temp.hoje() RETURNS date LANGUAGE sql STABLE AS $f$ SELECT private.brizu_dia_da_loja(pg_temp.id('loja'), clock_timestamp()) $f$;
CREATE FUNCTION pg_temp.resposta(_quem text, _chamada text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT coalesce(r ->> ''code'', ''ok'') || CASE WHEN (r ->> ''repetida'')::boolean THEN '' repetida'' ELSE '''' END FROM public.%s AS r', _chamada))
$f$;
CREATE FUNCTION pg_temp.lanca(_quem text, _nome text, _tipo text, _valor integer, _dia date, _forma text DEFAULT 'pix', _caixa boolean DEFAULT false,
                              _categoria text DEFAULT NULL, _texto text DEFAULT 'Prova') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.resposta(_quem, format('brizu_lancar(%L, %L, %L, %L, %L, %L, %L, %L, %L)', pg_temp.id('loja'), _tipo, _valor, _dia, _forma,
    pg_temp.id(_categoria), _texto, _caixa, pg_temp.chave(_nome)))
$f$;
CREATE FUNCTION pg_temp.corrige(_quem text, _nome text, _valor integer, _dia date, _forma text, _motivo text DEFAULT 'digitei errado',
                                _categoria text DEFAULT NULL, _texto text DEFAULT 'Prova') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.resposta(_quem, format('brizu_corrigir_lancamento(%L, %L, %L, %L, %L, %L, %L)', pg_temp.id(_nome), _valor, _dia, _forma,
    pg_temp.id(_categoria), _texto, _motivo))
$f$;
CREATE FUNCTION pg_temp.cancela(_quem text, _nome text, _motivo text DEFAULT 'lancei duas vezes') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.resposta(_quem, format('brizu_cancelar_lancamento(%L, %L)', pg_temp.id(_nome), _motivo)) $f$;
CREATE FUNCTION pg_temp.gasta(_quem text, _nome text, _valor integer, _texto text DEFAULT 'Café') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.resposta(_quem, format('brizu_despesa_do_caixa(%L, %L, %L, %L)', pg_temp.id('caixa'), _valor, _texto, pg_temp.chave(_nome))) $f$;
-- as três leituras abaixo são plpgsql: na mesma consulta que lança, uma função em SQL leria o que havia antes
-- tipo valor forma dia, relativo a hoje; "nada" quando não está no livro
CREATE FUNCTION pg_temp.livro(_nome text) RETURNS text LANGUAGE plpgsql AS $f$ BEGIN
  RETURN coalesce((SELECT concat_ws(' ', f.kind, f.amount_cents, f.payment_method, f.entry_date - pg_temp.hoje(),
                                    CASE WHEN f.cash_session_id IS NOT NULL THEN 'COM SESSÃO' END)
                     FROM public.finance_entries AS f WHERE f.id = pg_temp.id(_nome)), 'nada');
END $f$;
CREATE FUNCTION pg_temp.gaveta() RETURNS text LANGUAGE plpgsql AS $f$ BEGIN RETURN private.brizu_esperado_do_caixa(pg_temp.id('caixa'))::text; END $f$;
CREATE FUNCTION pg_temp.totais() RETURNS text LANGUAGE plpgsql AS $f$ BEGIN
  RETURN (SELECT coalesce(sum(f.amount_cents) FILTER (WHERE f.kind = 'income'), 0) || ' ' || coalesce(sum(f.amount_cents) FILTER (WHERE f.kind = 'expense'), 0)
    FROM public.finance_entries AS f WHERE f.shop_id = pg_temp.id('loja'));
END $f$;

DO $monta$
DECLARE n text; v uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'dona_b'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(n), 'prova-lancar-' || pg_temp.id(n) || '@teste.invalid', now());
    INSERT INTO public.profiles (id, full_name) VALUES (pg_temp.id(n), 'Prova ' || n) ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  END LOOP;
  SET LOCAL session_replication_role = origin;
  FOREACH n IN ARRAY ARRAY['dona', 'dona_b'] LOOP
    INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
    VALUES ('{barbearia}', pg_temp.id(n), 'Prova Lançar', 'prova-lancar-' || replace(pg_temp.id(n)::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo')
    RETURNING id INTO v;
    INSERT INTO ids VALUES (CASE n WHEN 'dona' THEN 'loja' ELSE 'loja_b' END, v);
    INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v, pg_temp.id(n), 'owner') ON CONFLICT DO NOTHING;
    INSERT INTO public.finance_categories (shop_id, name, kind) VALUES (v, 'Aluguel prova', 'expense') RETURNING id INTO v;
    INSERT INTO ids VALUES (CASE n WHEN 'dona' THEN 'aluguel' ELSE 'aluguel_b' END, v);
  END LOOP;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (pg_temp.id('loja'), pg_temp.id('socia'), 'owner'), (pg_temp.id('loja'), pg_temp.id('admin'), 'admin'), (pg_temp.id('loja'), pg_temp.id('gerente'), 'manager'),
         (pg_temp.id('loja'), pg_temp.id('recepcao'), 'reception'), (pg_temp.id('loja'), pg_temp.id('profissional'), 'professional');
END $monta$;

-- 1)
SELECT pg_temp.igual('1) aluguel de três dias atrás', pg_temp.lanca('dona', 'aluguel_dez', 'expense', 120000, pg_temp.hoje() - 3, 'pix', false, 'aluguel'), 'ok');
SELECT pg_temp.igual('1) no dia escolhido', pg_temp.livro('aluguel_dez'), 'expense 120000 pix -3');
SELECT pg_temp.igual('1) a sócia lança receita', pg_temp.lanca('socia', 'receita', 'income', 5000, pg_temp.hoje()), 'ok');
SELECT pg_temp.igual('1) amanhã', pg_temp.lanca('dona', 'x1', 'expense', 100, pg_temp.hoje() + 1), 'DATA_FUTURA');
SELECT pg_temp.igual('1) sem data', pg_temp.lanca('dona', 'x1', 'expense', 100, NULL), 'DATA_FUTURA');
SELECT pg_temp.igual('1) dois anos atrás', pg_temp.lanca('dona', 'x1', 'expense', 100, pg_temp.hoje() - 800), 'DATA_ANTIGA');
SELECT pg_temp.igual('1) zero', pg_temp.lanca('dona', 'x1', 'expense', 0, pg_temp.hoje()), 'VALOR_INVALIDO');
SELECT pg_temp.igual('1) forma inventada', pg_temp.lanca('dona', 'x1', 'expense', 100, pg_temp.hoje(), 'cheque'), 'FORMA_INVALIDA');
SELECT pg_temp.igual('1) categoria de outra loja', pg_temp.lanca('dona', 'x1', 'expense', 100, pg_temp.hoje(), 'pix', false, 'aluguel_b'), 'CATEGORIA_INVALIDA');
SELECT pg_temp.igual('1) categoria de despesa numa receita', pg_temp.lanca('dona', 'x1', 'income', 100, pg_temp.hoje(), 'pix', false, 'aluguel'), 'CATEGORIA_INVALIDA');
SELECT pg_temp.igual('1) nada disso entrou', pg_temp.livro('x1') || ' ' || pg_temp.totais(), 'nada 5000 120000');

-- 2)
SELECT pg_temp.igual('2) caixa fechado', pg_temp.lanca('dona', 'x2', 'expense', 100, pg_temp.hoje(), 'cash', true), 'CAIXA_FECHADO');
SELECT pg_temp.igual('2) abre', pg_temp.tenta('recepcao', format('SELECT public.brizu_abrir_caixa(%L, 10000) ->> ''ok''', pg_temp.id('loja'))), 'true');
INSERT INTO ids SELECT 'caixa', s.id FROM public.cash_register_sessions s WHERE s.shop_id = pg_temp.id('loja');
SELECT pg_temp.igual('2) Pix não sai da gaveta', pg_temp.lanca('dona', 'x2', 'expense', 100, pg_temp.hoje(), 'pix', true), 'SO_DINHEIRO_DE_HOJE');
SELECT pg_temp.igual('2) ontem não sai da gaveta de hoje', pg_temp.lanca('dona', 'x2', 'expense', 100, pg_temp.hoje() - 1, 'cash', true), 'SO_DINHEIRO_DE_HOJE');
SELECT pg_temp.igual('2) e nada ficou', pg_temp.livro('x2') || ' ' || pg_temp.gaveta(), 'nada 10000');
SELECT pg_temp.igual('2) saiu do caixa', pg_temp.lanca('dona', 'cafe', 'expense', 3000, pg_temp.hoje(), 'cash', true), 'ok');
SELECT pg_temp.igual('2) despesa uma vez, sem sessão', pg_temp.livro('cafe'), 'expense 3000 cash 0');
SELECT pg_temp.igual('2) gaveta uma vez', pg_temp.gaveta(), '7000');
SELECT pg_temp.igual('2) entrou no caixa', pg_temp.lanca('dona', 'aporte', 'income', 1000, pg_temp.hoje(), 'cash', true), 'ok');
SELECT pg_temp.igual('2) gaveta com a entrada', pg_temp.gaveta(), '8000');
SELECT pg_temp.igual('2) dinheiro de fora do caixa', pg_temp.lanca('dona', 'bolso', 'expense', 400, pg_temp.hoje(), 'cash', false), 'ok');
SELECT pg_temp.igual('2) não mexe na gaveta', pg_temp.gaveta(), '8000');

-- 3)
SELECT pg_temp.igual('3) sem dizer o que foi', pg_temp.gasta('recepcao', 'gelo', 500, ' '), 'DIGA_O_QUE_FOI');
SELECT pg_temp.igual('3) a recepção responde', pg_temp.gasta('recepcao', 'gelo', 500, 'Gelo'), 'ok');
SELECT pg_temp.igual('3) no livro e na gaveta', pg_temp.livro('gelo') || ' ' || pg_temp.gaveta(), 'expense 500 cash 0 7500');
SELECT pg_temp.igual('3) guarda quem respondeu', (SELECT created_by::text FROM public.finance_entries WHERE id = pg_temp.id('gelo')), pg_temp.id('recepcao')::text);
SELECT pg_temp.igual('3) a recepção não lê o livro', pg_temp.tenta('recepcao', 'SELECT count(*) FROM public.finance_entries'), '0');
SELECT pg_temp.igual('3) nem o mês', pg_temp.tenta('recepcao', format('SELECT public.brizu_financeiro_do_mes(%L)', pg_temp.id('loja'))), '42501');
SELECT pg_temp.igual('3) nem a lista', pg_temp.tenta('recepcao', format('SELECT public.brizu_financeiro_lancamentos(%L)', pg_temp.id('loja'))), '42501');
SELECT pg_temp.igual('3) nem o que mudou', pg_temp.tenta('recepcao', format('SELECT public.brizu_lancamentos_mudados(%L)', pg_temp.id('loja'))), '42501');
SELECT pg_temp.igual('3) mas vê o que saiu e entrou na gaveta', pg_temp.tenta('recepcao', format(
  'SELECT string_agg(m #>> ''{}'', '','' ORDER BY m #>> ''{}'') FROM jsonb_path_query(public.brizu_turnos_do_caixa(%L), ''$.turnos[*].motivos.*'') AS m',
  pg_temp.id('loja'))), 'Gelo,Prova,Prova');
SELECT pg_temp.igual('3) a dona vê quem foi', (SELECT string_agg(concat_ws(' ', i ->> 'origem', i ->> 'forma', i ->> 'quem', i ->> 'caixa'), ',')
  FROM jsonb_array_elements(pg_temp.tenta('dona', format('SELECT public.brizu_financeiro_lancamentos(%L)', pg_temp.id('loja')))::jsonb -> 'itens') i
 WHERE i ->> 'id' = pg_temp.id('gelo')::text), 'manual cash Prova recepcao open');
SELECT pg_temp.igual('3) a dona põe a categoria', pg_temp.corrige('dona', 'gelo', 500, pg_temp.hoje(), 'cash', 'faltava a categoria', 'aluguel', 'Gelo'), 'ok');

-- 4)
SELECT pg_temp.igual('4) o mesmo pedido', pg_temp.lanca('dona', 'cafe', 'expense', 3000, pg_temp.hoje(), 'cash', true), 'ok repetida');
SELECT pg_temp.igual('4) a mesma sangria', pg_temp.gasta('recepcao', 'gelo', 500, 'Gelo'), 'ok repetida');
SELECT pg_temp.igual('4) a gaveta não mudou', pg_temp.gaveta(), '7500');

-- 5)
SELECT pg_temp.igual('5) sem motivo', pg_temp.corrige('dona', 'aluguel_dez', 12000, pg_temp.hoje() - 3, 'pix', '  '), 'ESCREVA_O_MOTIVO');
SELECT pg_temp.igual('5) sem valor não vira cancelamento', pg_temp.corrige('dona', 'aluguel_dez', NULL, pg_temp.hoje() - 3, 'pix'), 'VALOR_INVALIDO');
SELECT pg_temp.igual('5) corrige valor e dia', pg_temp.corrige('socia', 'aluguel_dez', 12000, pg_temp.hoje() - 2, 'pix', 'um zero a mais', 'aluguel'), 'ok');
SELECT pg_temp.igual('5) ficou', pg_temp.livro('aluguel_dez'), 'expense 12000 pix -2');
SELECT pg_temp.igual('5) igual ao que está', pg_temp.corrige('dona', 'aluguel_dez', 12000, pg_temp.hoje() - 2, 'pix', 'nada', 'aluguel'), 'NADA_MUDOU');
SELECT pg_temp.igual('5) o antes, o depois, quem e por quê', (SELECT concat_ws(' ', h.tipo, h.valor_antes_cents, h.valor_depois_cents, h.dia_depois - h.dia_antes, h.explicacao, h.feito_por = pg_temp.id('socia'))
  FROM public.brizu_historico_do_livro h WHERE h.lancamento_id = pg_temp.id('aluguel_dez')), 'expense 120000 12000 1 um zero a mais t');
SELECT pg_temp.igual('5) com o caixa aberto, a gaveta acompanha', pg_temp.corrige('dona', 'cafe', 2000, pg_temp.hoje(), 'cash') || ' ' || pg_temp.gaveta(), 'ok 8500');
SELECT pg_temp.igual('5) mas não vira Pix', pg_temp.corrige('dona', 'cafe', 2000, pg_temp.hoje(), 'pix'), 'SO_DINHEIRO_DE_HOJE');
SELECT pg_temp.igual('5) cancela a entrada', pg_temp.cancela('dona', 'aporte') || ' ' || pg_temp.livro('aporte') || ' ' || pg_temp.gaveta(), 'ok nada 7500');
SELECT pg_temp.igual('5) cancelado não volta com o pedido antigo', pg_temp.lanca('dona', 'aporte', 'income', 1000, pg_temp.hoje(), 'cash', true) || ' ' || pg_temp.livro('aporte'), 'ok repetida nada');
SELECT pg_temp.igual('5) fecha o caixa', pg_temp.tenta('recepcao', format('SELECT ok FROM public.dz23_close_cash_session(%L, 7500)', pg_temp.id('caixa'))), 'true');
SELECT pg_temp.igual('5) fechou certo', (SELECT difference_cents::text FROM public.cash_register_sessions WHERE id = pg_temp.id('caixa')), '0');
SELECT pg_temp.igual('5) depois do caixa, valor não', pg_temp.corrige('dona', 'cafe', 1000, pg_temp.hoje(), 'cash'), 'CAIXA_JA_FECHOU');
SELECT pg_temp.igual('5) nem cancelar', pg_temp.cancela('dona', 'cafe'), 'CAIXA_JA_FECHOU');
SELECT pg_temp.igual('5) categoria e descrição, sim', pg_temp.corrige('dona', 'cafe', 2000, pg_temp.hoje(), 'cash', 'sem categoria', 'aluguel', 'Café da equipe'), 'ok');
SELECT pg_temp.igual('5) os totais usam o que ficou', pg_temp.totais(), '5000 14900');
SELECT pg_temp.igual('5) a lista do que mudou', (SELECT string_agg(concat_ws(' ', m ->> 'cancelado', m ->> 'explicacao', m #>> '{antes,centavos}', m #>> '{depois,centavos}'), ', ' ORDER BY n)
  FROM jsonb_array_elements(pg_temp.tenta('dona', format('SELECT public.brizu_lancamentos_mudados(%L)', pg_temp.id('loja')))::jsonb) WITH ORDINALITY AS x(m, n)),
  'false sem categoria 2000 2000, true lancei duas vezes 1000, false digitei errado 3000 2000, false um zero a mais 120000 12000, false faltava a categoria 500 500');
SELECT pg_temp.igual('5) ninguém apaga o histórico', pg_temp.tenta('dona', format('DELETE FROM public.brizu_historico_do_livro WHERE shop_id = %L RETURNING 1', pg_temp.id('loja'))), '42501');

SELECT pg_temp.igual('5) o mês passado também se lê', pg_temp.tenta('dona', format('SELECT public.brizu_financeiro_do_mes(%L, %L) ->> ''despesas_centavos''', pg_temp.id('loja'),
  pg_temp.hoje() - 400)), '0');
SELECT pg_temp.igual('5) até 24 meses para trás', pg_temp.tenta('dona', format('SELECT public.brizu_financeiro_do_mes(%L, %L) ->> ''despesas_centavos''', pg_temp.id('loja'),
  (date_trunc('month', pg_temp.hoje()::timestamp) - interval '24 months')::date)), '0');
SELECT pg_temp.igual('5) 25 meses, não', pg_temp.tenta('dona', format('SELECT public.brizu_financeiro_do_mes(%L, %L)', pg_temp.id('loja'),
  (date_trunc('month', pg_temp.hoje()::timestamp) - interval '1 day' - interval '24 months')::date)), '22023');
SELECT pg_temp.igual('5) mês que vem, não', pg_temp.tenta('dona', format('SELECT public.brizu_financeiro_do_mes(%L, %L)', pg_temp.id('loja'),
  (date_trunc('month', pg_temp.hoje()::timestamp) + interval '1 month')::date)), '22023');
SELECT pg_temp.igual('5) uma função só: a chamada do app antigo não fica ambígua', (SELECT count(*)::text FROM pg_proc WHERE proname = 'brizu_financeiro_do_mes'), '1');
SELECT pg_temp.igual('5) e o do lançamento soma o corrigido', (pg_temp.tenta('dona', format('SELECT public.brizu_financeiro_do_mes(%L, %L) ->> ''despesas_centavos''', pg_temp.id('loja'),
  pg_temp.hoje() - 2))::integer >= 12000)::text, 'true');

-- a tela abre um mês passado pela "página" que vem depois do último instante dele
SELECT pg_temp.igual('5) a lista do mês do lançamento', (SELECT count(*)::text FROM jsonb_array_elements(pg_temp.tenta('dona', format(
  'SELECT public.brizu_financeiro_lancamentos(%L, %L, ''infinity'', ''ffffffff-ffff-ffff-ffff-ffffffffffff'')', pg_temp.id('loja'),
  (date_trunc('month', (pg_temp.hoje() - 2)::timestamp) + interval '1 month - 1 day')::date))::jsonb -> 'itens') i WHERE i ->> 'id' = pg_temp.id('aluguel_dez')::text), '1');

-- 6)
INSERT INTO ids VALUES ('da_comanda', gen_random_uuid()), ('antigo', gen_random_uuid()), ('comanda', gen_random_uuid());
INSERT INTO public.comandas (id, shop_id) VALUES (pg_temp.id('comanda'), pg_temp.id('loja'));
INSERT INTO public.finance_entries (id, shop_id, kind, amount_cents, payment_method, comanda_id, created_by)
VALUES (pg_temp.id('da_comanda'), pg_temp.id('loja'), 'income', 900, 'pix', pg_temp.id('comanda'), pg_temp.id('dona'));
INSERT INTO public.finance_entries (id, shop_id, kind, amount_cents, created_by) VALUES (pg_temp.id('antigo'), pg_temp.id('loja'), 'expense', 50, pg_temp.id('dona'));
DO $seis$
DECLARE q text; alvo text;
BEGIN
  FOREACH alvo IN ARRAY ARRAY['da_comanda', 'antigo'] LOOP
    PERFORM pg_temp.igual('6) corrige ' || alvo, pg_temp.corrige('dona', alvo, 1, pg_temp.hoje(), 'pix'), 'NAO_E_MANUAL');
    PERFORM pg_temp.igual('6) cancela ' || alvo, pg_temp.cancela('dona', alvo), 'NAO_E_MANUAL');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'dona_b'] LOOP
    PERFORM pg_temp.igual('6) lança: ' || q, pg_temp.lanca(q, 'x6', 'expense', 1, pg_temp.hoje()), '42501');
    PERFORM pg_temp.igual('6) corrige: ' || q, pg_temp.corrige(q, 'receita', 1, pg_temp.hoje(), 'pix'), '42501');
    PERFORM pg_temp.igual('6) cancela: ' || q, pg_temp.cancela(q, 'receita'), '42501');
    PERFORM pg_temp.igual('6) lê o que mudou: ' || q, pg_temp.tenta(q, format('SELECT public.brizu_lancamentos_mudados(%L)', pg_temp.id('loja'))), '42501');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['profissional', 'cliente', 'estranho', 'dona_b'] LOOP
    PERFORM pg_temp.igual('6) despesa do caixa: ' || q, pg_temp.gasta(q, 'x6', 1), '42501');
  END LOOP;
  PERFORM pg_temp.igual('6) caixa fechado', pg_temp.gasta('recepcao', 'x6', 1), 'CAIXA_FECHADO');
  PERFORM pg_temp.igual('6) nada entrou', pg_temp.livro('x6'), 'nada');
  -- com a chave de um lançamento de outro estabelecimento: erro, e não uma resposta que confirme que ele existe
  PERFORM pg_temp.igual('6) chave alheia', pg_temp.tenta('dona_b', format('SELECT public.brizu_lancar(%L, ''expense'', 1, %L, ''pix'', NULL, NULL, false, %L)',
    pg_temp.id('loja_b'), pg_temp.hoje(), pg_temp.id('receita'))), '23505');
END $seis$;
-- a antiga aparece como antiga, a da comanda não oferece nada
SELECT pg_temp.igual('6) origem na lista', (SELECT string_agg(coalesce(i ->> 'origem', 'nenhuma'), ',' ORDER BY i ->> 'origem')
  FROM jsonb_array_elements(pg_temp.tenta('dona', format('SELECT public.brizu_financeiro_lancamentos(%L)', pg_temp.id('loja')))::jsonb -> 'itens') i
 WHERE i ->> 'id' IN (pg_temp.id('antigo')::text, pg_temp.id('da_comanda')::text)), 'antigo,nenhuma');

-- 7)
UPDATE ids SET id = gen_random_uuid() WHERE nome = 'caixa';
INSERT INTO public.cash_register_sessions (id, shop_id, opened_by) VALUES (pg_temp.id('caixa'), pg_temp.id('loja'), pg_temp.id('dona'));
CREATE FUNCTION pg_temp.plano(_estado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET plan = 'pro', plan_status = CASE _estado WHEN 'vencido' THEN 'past_due' ELSE 'active' END,
         trial_ends_at = now() - interval '60 days',
         plan_expires_at = now() + CASE _estado WHEN 'vencido' THEN interval '-10 days' ELSE interval '20 days' END,
         suspensa_em = CASE _estado WHEN 'suspenso' THEN now() END
   WHERE id = pg_temp.id('loja');
  DELETE FROM public.subscription_overrides WHERE shop_id = pg_temp.id('loja');
  INSERT INTO public.subscription_overrides (shop_id, new_plan, action, source, reason, granted_by, active)
  SELECT pg_temp.id('loja'), 'free', 'block', 'manual', 'prova', pg_temp.id('dona'), true WHERE _estado = 'bloqueado';
  SET LOCAL session_replication_role = origin;
END $f$;
DO $sete$
DECLARE x record;
BEGIN
  FOR x IN SELECT * FROM (VALUES ('em dia', 'ok', 'ok'), ('vencido', '42501', 'ok'), ('suspenso', '42501', '42501'), ('bloqueado', '42501', '42501')) t(estado, novo, existente) LOOP
    PERFORM pg_temp.plano('em dia');
    PERFORM pg_temp.igual('7) para corrigir', pg_temp.lanca('dona', 'corrigir ' || x.estado, 'expense', 700, pg_temp.hoje()), 'ok');
    PERFORM pg_temp.igual('7) para cancelar', pg_temp.lanca('dona', 'cancelar ' || x.estado, 'expense', 800, pg_temp.hoje()), 'ok');
    PERFORM pg_temp.plano(x.estado);
    PERFORM pg_temp.igual('7) lança: ' || x.estado, pg_temp.lanca('dona', 'novo ' || x.estado, 'expense', 900, pg_temp.hoje()), x.novo);
    PERFORM pg_temp.igual('7) corrige: ' || x.estado, pg_temp.corrige('dona', 'corrigir ' || x.estado, 750, pg_temp.hoje(), 'pix'), x.existente);
    PERFORM pg_temp.igual('7) cancela: ' || x.estado, pg_temp.cancela('dona', 'cancelar ' || x.estado), x.existente);
    PERFORM pg_temp.igual('7) despesa do caixa: ' || x.estado, pg_temp.gasta('recepcao', 'gasto ' || x.estado, 100), x.existente);
    PERFORM pg_temp.igual('7) o que ficou no livro: ' || x.estado,
      (SELECT string_agg(split_part(i.nome, ' ', 1) || ' ' || f.amount_cents, ', ' ORDER BY i.nome)
         FROM ids i JOIN public.finance_entries f ON f.id = i.id WHERE i.nome LIKE '% ' || x.estado),
      CASE x.estado WHEN 'em dia' THEN 'corrigir 750, gasto 100, novo 900' WHEN 'vencido' THEN 'corrigir 750, gasto 100'
                    ELSE 'cancelar 800, corrigir 700' END);
  END LOOP;
END $sete$;

ROLLBACK;
