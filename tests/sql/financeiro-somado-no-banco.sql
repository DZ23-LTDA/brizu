-- PLANO-BRIZU R63 (migração 20261124003153): o mês do Financeiro somado no banco.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de uma
-- sessão authenticator: com session_user = postgres, brizu_dona_da_loja libera quem pergunta).
--
-- Semente: 1.300 receitas e 1.150 despesas no mês corrente da loja (cada lado passa das 1.000
-- linhas em que a API corta e das 500 da tela antiga), espalhadas pelos dias do mês, com dia e
-- instante repetidos para o cursor desempatar pelo id; a mesma categoria com receita e despesa;
-- lançamentos no último dia do mês anterior e no primeiro do seguinte; outra loja.
-- Prova: totais, categorias e páginas iguais à soma direta; só a dona e a sócia leem.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE esperado (chave text PRIMARY KEY, valor bigint NOT NULL) ON COMMIT DROP;
GRANT SELECT ON ids, esperado TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.val(_chave text) RETURNS bigint LANGUAGE sql STABLE AS
  $f$ SELECT e.valor FROM esperado e WHERE e.chave = _chave $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio anyelement, _certo anyelement) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
CREATE FUNCTION pg_temp.recusa(_q text, _codigo text, _mensagem text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE _q;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = _codigo AND SQLERRM LIKE _mensagem THEN RETURN; END IF;
    RAISE EXCEPTION 'FALHOU: recusa errada (% %) em: %', SQLSTATE, SQLERRM, _q;
  END;
  RAISE EXCEPTION 'FALHOU: devia recusar (%): %', _codigo, _q;
END $f$;
CREATE FUNCTION pg_temp.sou(_nome text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', (SELECT i.id FROM ids i WHERE i.nome = _nome))::text, true)
$f$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

DO $monta$
DECLARE
  n text; v_loja uuid; v_loja_b uuid; v_servicos uuid; v_mista uuid;
  -- o mês no relógio da loja, calculado sem a rotina
  v_mes date := to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-01')::date;
  v_ultimo date := (v_mes + interval '1 month' - interval '1 day')::date;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona','socia','dona_b','admin','gerente','recepcao','profissional','cliente','exmembro','plataforma','solto'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  INSERT INTO auth.users (id, email) SELECT i.id, 'prova-financeiro-' || i.id || '@teste.invalid' FROM ids i;
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Financeiro A', 'prova-financeiro-a-' || replace(pg_temp.id('dona')::text, '-', ''),
          'active', now() + interval '10 days') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Financeiro B', 'prova-financeiro-b-' || replace(pg_temp.id('dona_b')::text, '-', ''),
          'active', now() + interval '10 days') RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('profissional'), 'professional'), (v_loja_b, pg_temp.id('dona_b'), 'owner')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, created_at)
  VALUES (v_loja, 'Cliente com conta', '+5511900098162', pg_temp.id('cliente'), '2020-01-01');
  -- foi sócia e saiu
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, pg_temp.id('exmembro'), 'owner');
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('exmembro');
  INSERT INTO public.finance_categories (shop_id, name, kind) VALUES (v_loja, 'Serviços Prova', 'income') RETURNING id INTO v_servicos;
  INSERT INTO public.finance_categories (shop_id, name, kind) VALUES (v_loja, 'Mista', 'expense') RETURNING id INTO v_mista;
  -- valores todos diferentes: uma linha a menos muda a soma. Grupos de 7 com dia e instante iguais
  INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date, created_at)
  SELECT v_loja, CASE g % 3 WHEN 0 THEN v_servicos WHEN 1 THEN v_mista END, 'income', 1000 + g, 'Entrada ' || g,
         v_mes + (g / 7) % (v_ultimo - v_mes + 1), now() - (g / 7) * interval '1 hour'
    FROM generate_series(1, 1300) g;
  INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, entry_date, created_at)
  SELECT v_loja, CASE WHEN g % 2 = 0 THEN v_mista END, 'expense', 500 + g,
         v_mes + (g / 7) % (v_ultimo - v_mes + 1), now() - (g / 7) * interval '1 hour'
    FROM generate_series(1, 1150) g;
  -- fora do mês, dos dois lados, e outra loja: não entram em nada
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, description, entry_date) VALUES
    (v_loja, 'income', 7000001, 'mês anterior', v_mes - 1),
    (v_loja, 'income', 7000002, 'mês seguinte', v_ultimo + 1),
    (v_loja_b, 'income', 4321, 'outra loja', v_mes),
    (v_loja_b, 'expense', 321, 'outra loja', v_ultimo);
  INSERT INTO ids VALUES ('loja', v_loja), ('loja_b', v_loja_b), ('servicos', v_servicos), ('mista', v_mista);
  INSERT INTO esperado
  SELECT 'receitas', sum(1000 + g) FROM generate_series(1, 1300) g
  UNION ALL SELECT 'despesas', sum(500 + g) FROM generate_series(1, 1150) g
  UNION ALL SELECT 'mista_receita', sum(1000 + g) FROM generate_series(1, 1300) g WHERE g % 3 = 1
  UNION ALL SELECT 'mista_despesa', sum(500 + g) FROM generate_series(1, 1150) g WHERE g % 2 = 0
  UNION ALL SELECT 'sem_receita', sum(1000 + g) FROM generate_series(1, 1300) g WHERE g % 3 = 2;
  SET LOCAL session_replication_role = origin;
END $monta$;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

-- 1) a dona e a sócia: o mês inteiro, igual à soma direta, acima de 1.000 linhas de cada lado
DO $mes$
DECLARE quem text; r jsonb; c jsonb;
BEGIN
  FOREACH quem IN ARRAY ARRAY['dona', 'socia'] LOOP
    PERFORM pg_temp.sou(quem);
    r := public.brizu_financeiro_do_mes(pg_temp.id('loja'));
    PERFORM pg_temp.igual(quem || ': receitas', (r->>'receitas_centavos')::bigint, pg_temp.val('receitas'));
    PERFORM pg_temp.igual(quem || ': despesas', (r->>'despesas_centavos')::bigint, pg_temp.val('despesas'));
  END LOOP;
  -- Serviços, Mista (receita), Mista (despesa) e as duas sem categoria
  PERFORM pg_temp.igual('linhas do DRE', jsonb_array_length(r->'categorias'), 5);
  PERFORM pg_temp.igual('DRE do maior para o menor',
    (SELECT array_agg((x.v->>'total_centavos')::bigint ORDER BY x.n) FROM jsonb_array_elements(r->'categorias') WITH ORDINALITY x(v, n)),
    (SELECT array_agg((v->>'total_centavos')::bigint ORDER BY (v->>'total_centavos')::bigint DESC) FROM jsonb_array_elements(r->'categorias') v));
  FOR c IN SELECT * FROM jsonb_array_elements(r->'categorias') LOOP
    IF c->>'nome' = 'Mista' THEN
      PERFORM pg_temp.igual('Mista, ' || (c->>'tipo'), (c->>'total_centavos')::bigint,
        pg_temp.val(CASE c->>'tipo' WHEN 'income' THEN 'mista_receita' ELSE 'mista_despesa' END));
    ELSIF c->>'categoria' IS NULL AND c->>'tipo' = 'income' THEN
      PERFORM pg_temp.igual('receita sem categoria', (c->>'total_centavos')::bigint, pg_temp.val('sem_receita'));
      PERFORM pg_temp.igual('sem categoria, sem nome', c->>'nome', NULL::text);
    END IF;
  END LOOP;
END $mes$;

-- 2) as páginas trazem todos os lançamentos do mês, uma vez cada, em ordem, e somam o mesmo
SELECT pg_temp.sou('dona');
DO $paginas$
DECLARE
  r jsonb; p jsonb := 'null'; v_ids uuid[] := '{}'; v_entrou bigint := 0; v_saiu bigint := 0; paginas int := 0;
BEGIN
  LOOP
    r := public.brizu_financeiro_lancamentos(pg_temp.id('loja'), (p->>'antes_do_dia')::date,
           (p->>'antes_de')::timestamptz, (p->>'antes_id')::uuid, 50);
    paginas := paginas + 1;
    v_ids := v_ids || ARRAY(SELECT (x.v->>'id')::uuid FROM jsonb_array_elements(r->'itens') WITH ORDINALITY x(v, n) ORDER BY x.n);
    v_entrou := v_entrou + (SELECT coalesce(sum((i->>'centavos')::bigint), 0) FROM jsonb_array_elements(r->'itens') i WHERE i->>'tipo' = 'income');
    v_saiu := v_saiu + (SELECT coalesce(sum((i->>'centavos')::bigint), 0) FROM jsonb_array_elements(r->'itens') i WHERE i->>'tipo' = 'expense');
    p := r->'proximo';
    EXIT WHEN p = 'null'::jsonb;
    PERFORM pg_temp.igual('página cheia quando há próxima', jsonb_array_length(r->'itens'), 50);
    IF paginas > 200 THEN RAISE EXCEPTION 'FALHOU: a lista não termina'; END IF;
  END LOOP;
  -- 2.450 lançamentos: a última página, cheia, não promete outra
  PERFORM pg_temp.igual('páginas', paginas, 49);
  PERFORM pg_temp.igual('lançamentos distintos', (SELECT count(DISTINCT u) FROM unnest(v_ids) u), 2450::bigint);
  PERFORM pg_temp.igual('lançamentos', cardinality(v_ids), 2450);
  -- a ordem inteira, com os empates de dia e de instante, contra a leitura direta do livro
  PERFORM pg_temp.igual('do mais novo para o mais antigo', v_ids,
    (SELECT array_agg(f.id ORDER BY f.entry_date DESC, f.created_at DESC, f.id DESC) FROM public.finance_entries f
      WHERE f.shop_id = pg_temp.id('loja')
        AND to_char(f.entry_date, 'YYYY-MM') = to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM')));
  PERFORM pg_temp.igual('receitas da lista', v_entrou, pg_temp.val('receitas'));
  PERFORM pg_temp.igual('despesas da lista', v_saiu, pg_temp.val('despesas'));
  PERFORM pg_temp.igual('nome da categoria na linha',
    (SELECT count(*) FROM jsonb_array_elements(public.brizu_financeiro_lancamentos(pg_temp.id('loja'), NULL, NULL, NULL, 100)->'itens') i
      WHERE i->>'categoria' IN ('Serviços Prova', 'Mista')) > 0, true);
END $paginas$;
-- cursor de um mês que já virou: a página continua naquele mês, não pula para o corrente
SELECT pg_temp.igual('página do mês do cursor',
  (SELECT array_agg(i->>'descricao') FROM jsonb_array_elements(public.brizu_financeiro_lancamentos(pg_temp.id('loja'),
     (to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-01')::date - 1), 'infinity', pg_temp.id('loja'), 50)->'itens') i),
  ARRAY['mês anterior']);
SELECT pg_temp.recusa(format('SELECT public.brizu_financeiro_lancamentos(%L, current_date)', pg_temp.id('loja')), '22023', 'financeiro:%');
SELECT pg_temp.recusa(format('SELECT public.brizu_financeiro_lancamentos(%L, current_date, now())', pg_temp.id('loja')), '22023', 'financeiro:%');
SELECT pg_temp.recusa(format('SELECT public.brizu_financeiro_lancamentos(%L, NULL, NULL, NULL, 101)', pg_temp.id('loja')), '22023', 'financeiro:%');
SELECT pg_temp.recusa(format('SELECT public.brizu_financeiro_lancamentos(%L, NULL, NULL, NULL, 0)', pg_temp.id('loja')), '22023', 'financeiro:%');

-- 3) a dona de B vê só a loja dela
SELECT pg_temp.sou('dona_b');
DO $b$
DECLARE r jsonb := public.brizu_financeiro_do_mes(pg_temp.id('loja_b'));
BEGIN
  PERFORM pg_temp.igual('receitas de B', (r->>'receitas_centavos')::bigint, 4321::bigint);
  PERFORM pg_temp.igual('despesas de B', (r->>'despesas_centavos')::bigint, 321::bigint);
  PERFORM pg_temp.igual('lista de B', jsonb_array_length(public.brizu_financeiro_lancamentos(pg_temp.id('loja_b'))->'itens'), 2);
END $b$;

-- 4) quem não é a dona não lê nada
DO $papeis$
DECLARE quem text;
BEGIN
  -- a dona e a sócia leem: a recusa seria um erro aqui
  FOREACH quem IN ARRAY ARRAY['dona','socia'] LOOP
    PERFORM pg_temp.sou(quem);
    PERFORM public.brizu_financeiro_do_mes(pg_temp.id('loja'));
    PERFORM public.brizu_financeiro_lancamentos(pg_temp.id('loja'));
  END LOOP;
  FOREACH quem IN ARRAY ARRAY['admin','gerente','recepcao','profissional','cliente','exmembro','dona_b','plataforma','solto'] LOOP
    PERFORM pg_temp.sou(quem);
    PERFORM pg_temp.recusa(format('SELECT public.brizu_financeiro_do_mes(%L)', pg_temp.id('loja')), '42501', 'financeiro:%');
    PERFORM pg_temp.recusa(format('SELECT public.brizu_financeiro_lancamentos(%L)', pg_temp.id('loja')), '42501', 'financeiro:%');
  END LOOP;
END $papeis$;
SELECT pg_temp.sou('dona');
SELECT pg_temp.recusa('SELECT public.brizu_financeiro_do_mes(NULL)', '42501', 'financeiro:%');
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT pg_temp.recusa(format('SELECT public.brizu_financeiro_do_mes(%L)', pg_temp.id('loja')), '42501', 'financeiro:%');
SET LOCAL ROLE anon;
SELECT pg_temp.recusa(format('SELECT public.brizu_financeiro_do_mes(%L)', pg_temp.id('loja')), '42501', 'permission denied%');
SELECT pg_temp.recusa(format('SELECT public.brizu_financeiro_lancamentos(%L)', pg_temp.id('loja')), '42501', 'permission denied%');
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- 5) mês sem lançamento: zeros e lista vazia, nunca nulo
DELETE FROM public.finance_entries WHERE shop_id = pg_temp.id('loja');
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('dona');
SELECT pg_temp.igual('mês vazio', public.brizu_financeiro_do_mes(pg_temp.id('loja')),
  '{"receitas_centavos": 0, "despesas_centavos": 0, "devolucoes_centavos": 0, "categorias": []}'::jsonb);
SELECT pg_temp.igual('lista vazia', public.brizu_financeiro_lancamentos(pg_temp.id('loja')), '{"itens": [], "proximo": null}'::jsonb);
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- 6) a sócia lança como a tela (brizu_lancar) e o mês dela já mostra; a gerente não lança
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('socia');
SELECT pg_temp.igual('a sócia lança', public.brizu_lancar(pg_temp.id('loja'), 'income', 1500, (now() AT TIME ZONE 'America/Sao_Paulo')::date, 'pix', NULL, NULL, false,
  gen_random_uuid())->>'ok', 'true');
SELECT pg_temp.igual('lançamento da sócia', (public.brizu_financeiro_do_mes(pg_temp.id('loja'))->>'receitas_centavos')::bigint, 1500::bigint);
SELECT pg_temp.sou('gerente');
SELECT pg_temp.recusa(format('SELECT public.brizu_lancar(%L, %L, 1, current_date - 1, ''pix'', NULL, NULL, false, gen_random_uuid())', pg_temp.id('loja'), 'income'),
  '42501', 'forbidden');
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- 7) percentual de comissão: a dona, pela API, só grava de 0 a 100 (NaN virava comissão NaN)
INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('loja'), 'Prova Percentual');
INSERT INTO public.services (shop_id, name) VALUES (pg_temp.id('loja'), 'Prova Percentual');
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('dona');
DO $percentual$
DECLARE t text; v text; n int;
BEGIN
  FOREACH t IN ARRAY ARRAY['professionals', 'services'] LOOP
    FOREACH v IN ARRAY ARRAY['NaN', 'Infinity', '100.01', '-1'] LOOP
      PERFORM pg_temp.recusa(format('UPDATE public.%I SET commission_pct = %L WHERE shop_id = %L', t, v, pg_temp.id('loja')),
        '23514', '%' || t || '_commission_pct_0_a_100%');
    END LOOP;
    FOREACH v IN ARRAY ARRAY['0', '100'] LOOP
      EXECUTE format('UPDATE public.%I SET commission_pct = %L WHERE shop_id = %L', t, v, pg_temp.id('loja'));
      GET DIAGNOSTICS n = ROW_COUNT;
      PERFORM pg_temp.igual(t || ' aceita ' || v, n, 1);
    END LOOP;
  END LOOP;
  -- serviço sem percentual próprio usa o do profissional
  UPDATE public.services SET commission_pct = NULL WHERE shop_id = pg_temp.id('loja');
END $percentual$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $fim$ BEGIN RAISE NOTICE 'financeiro-somado-no-banco: OK'; END $fim$;
ROLLBACK;
