-- RPCs do financeiro da dona (migração 20261124002160, PLANO-BRIZU 2.3k), pela
-- API de verdade: sessão authenticator com o papel e o JWT de cada pessoa (por
-- isso roda como supabase_admin; ver scripts/test-db-local.mjs).
--   brizu_financeiro_recebimentos_kpis: hoje, semana e mês no relógio da loja
--     (instantes passados pelo servidor), só comandas FECHADAS, nada a partir de
--     _ate (data no futuro), nada de outra loja; comanda fechada sem closed_at
--     aparece em fechada_sem_data e não muda as somas;
--   brizu_financeiro_pagamentos: por método, quantidade e soma de total_cents (que
--     já é o líquido: dz23_close_comanda grava total = subtotal - desconto; o
--     desconto NÃO é subtraído de novo), em [_inicio, _fim); o total da semana
--     bate com o indicador da semana; devolve jsonb {linhas, fechada_sem_data}
--     (20261124002180): o sinal da comanda fechada sem data vem com ou sem
--     linhas no período;
--   só a dona: recepção, profissional, dona de OUTRA loja e usuário sem vínculo
--     recebem 42501 ("restrito ao dono"); anon não executa (sem EXECUTE);
--   período inválido: 22023.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.anonimo() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  EXECUTE 'SET LOCAL ROLE anon';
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
-- brizu_financeiro_pagamentos devolve jsonb {linhas, fechada_sem_data} (20261124002180):
-- as linhas por método viram tabela para as asserções
CREATE FUNCTION pg_temp.linhas(_j jsonb)
RETURNS TABLE(metodo text, quantidade bigint, liquido_cents bigint) LANGUAGE sql STABLE AS $f$
  SELECT x.metodo, x.quantidade, x.liquido_cents
    FROM jsonb_to_recordset(_j -> 'linhas') AS x(metodo text, quantidade bigint, liquido_cents bigint)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.anonimo(), pg_temp.confere(boolean, text),
  pg_temp.id(text), pg_temp.linhas(jsonb) TO PUBLIC;

-- quarta 3/12/2026 no relógio de Brasília (UTC-3): hoje começa 03:00Z, a
-- semana (últimos 7 dias) em 27/11, o mês em 1/12 e tudo acaba em 4/12 03:00Z
CREATE TEMP TABLE periodo (hoje timestamptz, semana timestamptz, mes timestamptz, ate timestamptz)
  ON COMMIT DROP;
INSERT INTO periodo VALUES
  ('2026-12-03 03:00:00+00', '2026-11-27 03:00:00+00', '2026-12-01 03:00:00+00', '2026-12-04 03:00:00+00');
GRANT SELECT ON periodo TO PUBLIC;
CREATE TEMP TABLE pag (metodo text, quantidade bigint, liquido_cents bigint) ON COMMIT DROP;
GRANT SELECT, INSERT ON pag TO PUBLIC;

-- montagem
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_recep uuid := gen_random_uuid();
  v_prof uuid := gen_random_uuid(); v_dona_b uuid := gen_random_uuid();
  v_solto uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_dona, 'prova-fin-dona-' || v_dona || '@teste.invalid', now()),
    (v_recep, 'prova-fin-recep-' || v_recep || '@teste.invalid', now()),
    (v_prof, 'prova-fin-prof-' || v_prof || '@teste.invalid', now()),
    (v_dona_b, 'prova-fin-donab-' || v_dona_b || '@teste.invalid', now()),
    (v_solto, 'prova-fin-solto-' || v_solto || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova Fin A', 'prova-fin-a-' || replace(v_dona::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova Fin B', 'prova-fin-b-' || replace(v_dona_b::text, '-', ''), now() + interval '10 days')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_recep, 'reception'), (v_loja, v_prof, 'professional'),
    (v_loja_b, v_dona_b, 'owner')
  ON CONFLICT DO NOTHING;

  INSERT INTO public.comandas (shop_id, status, payment_method, total_cents, discount_cents, closed_at) VALUES
    -- hoje 10:00 na loja
    (v_loja, 'closed', 'cash', 100, 0, '2026-12-03 13:00:00+00'),
    -- 2/12 às 23:00 na loja: ontem (no dia UTC já seria hoje)
    (v_loja, 'closed', 'pix', 200, 0, '2026-12-03 02:00:00+00'),
    -- 30/11: na semana, fora do mês; subtotal 400 com desconto de 50, gravado
    -- como dz23_close_comanda grava: total_cents 350 (já líquido), discount_cents 50
    (v_loja, 'closed', 'credit', 350, 50, '2026-11-30 15:00:00+00'),
    -- cupom que cobre tudo: dz23_close_comanda limita o desconto ao subtotal (total 0)
    (v_loja, 'closed', 'debit', 0, 100, '2026-12-03 14:00:00+00'),
    -- sem método
    (v_loja, 'closed', NULL, 1000, 0, '2026-12-03 15:00:00+00'),
    -- 20/11: fora da semana e do mês
    (v_loja, 'closed', 'cash', 800, 0, '2026-11-20 15:00:00+00'),
    -- 4/12 00:30 na loja: amanhã (data no futuro), fora de tudo
    (v_loja, 'closed', 'cash', 3200, 0, '2026-12-04 03:30:00+00'),
    -- cancelada hoje: não é receita
    (v_loja, 'canceled', 'cash', 999, 0, '2026-12-03 16:00:00+00'),
    -- fechada com data DEPOIS de agora (dado anômalo): nunca entra, nem com período no futuro
    (v_loja, 'closed', 'cash', 9100, 0, now() + interval '3 days'),
    -- de outra loja, hoje
    (v_loja_b, 'closed', 'cash', 5000, 0, '2026-12-03 13:00:00+00');
  INSERT INTO public.comandas (shop_id, status, payment_method, total_cents, opened_at)
  VALUES (v_loja, 'open', 'cash', 1600, '2026-12-03 12:00:00+00');

  INSERT INTO ids VALUES ('dona', v_dona), ('recep', v_recep), ('prof', v_prof), ('dona_b', v_dona_b),
    ('solto', v_solto), ('loja', v_loja), ('loja_b', v_loja_b);
  SET LOCAL session_replication_role = origin;
END $$;

-- EXECUTE: anon não; authenticated sim (a regra de quem vê é a da dona, dentro)
DO $$
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege('anon',
    'public.brizu_financeiro_pagamentos(uuid, timestamptz, timestamptz)', 'EXECUTE'),
    'anon executa brizu_financeiro_pagamentos');
  PERFORM pg_temp.confere(NOT has_function_privilege('anon',
    'public.brizu_financeiro_recebimentos_kpis(uuid, timestamptz, timestamptz, timestamptz, timestamptz)', 'EXECUTE'),
    'anon executa brizu_financeiro_recebimentos_kpis');
  PERFORM pg_temp.confere(has_function_privilege('authenticated',
    'public.brizu_financeiro_pagamentos(uuid, timestamptz, timestamptz)', 'EXECUTE'),
    'authenticated sem EXECUTE em brizu_financeiro_pagamentos');
  PERFORM pg_temp.confere(has_function_privilege('authenticated',
    'public.brizu_financeiro_recebimentos_kpis(uuid, timestamptz, timestamptz, timestamptz, timestamptz)', 'EXECUTE'),
    'authenticated sem EXECUTE em brizu_financeiro_recebimentos_kpis');
  PERFORM pg_temp.confere(NOT has_function_privilege('anon',
    'public.brizu_financeiro_recebimentos_lista(uuid, timestamptz, timestamptz, uuid, integer)', 'EXECUTE'),
    'anon executa brizu_financeiro_recebimentos_lista');
  PERFORM pg_temp.confere(has_function_privilege('authenticated',
    'public.brizu_financeiro_recebimentos_lista(uuid, timestamptz, timestamptz, uuid, integer)', 'EXECUTE'),
    'authenticated sem EXECUTE em brizu_financeiro_recebimentos_lista');
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

-- ===== indicadores: a dona
DO $$
DECLARE r record; p record;
BEGIN
  SELECT * INTO p FROM periodo;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.brizu_financeiro_recebimentos_kpis(pg_temp.id('loja'), p.hoje, p.semana, p.mes, p.ate);
  RESET ROLE;
  -- hoje: 100 + 0 (débito) + 1000 (sem método); semana: + 200 + 350; mês: hoje + 200
  -- (a semana, 1650, é o mesmo total que Pagamentos mostra para a semana, abaixo)
  PERFORM pg_temp.confere(r.hoje_cents = 1100, 'hoje deveria ser 1100, veio ' || r.hoje_cents);
  PERFORM pg_temp.confere(r.semana_cents = 1650, 'semana deveria ser 1650, veio ' || r.semana_cents);
  PERFORM pg_temp.confere(r.mes_cents = 1300, 'mês deveria ser 1300, veio ' || r.mes_cents);
  PERFORM pg_temp.confere(r.fechada_sem_data IS NULL, 'não há comanda fechada sem data');
END $$;

-- ===== pagamentos: a dona, semana inteira
DO $$
DECLARE p record; v_total bigint; v_qtd bigint; v_linhas int; v_j jsonb;
BEGIN
  SELECT * INTO p FROM periodo;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  v_j := public.brizu_financeiro_pagamentos(pg_temp.id('loja'), p.semana, p.ate);
  INSERT INTO pag SELECT * FROM pg_temp.linhas(v_j);
  RESET ROLE;
  -- sem comanda fechada sem data na loja: o sinal vem nulo (a chave existe)
  PERFORM pg_temp.confere(v_j ? 'fechada_sem_data' AND v_j -> 'fechada_sem_data' = 'null'::jsonb,
    'pagamentos: fechada_sem_data deveria vir nulo, veio ' || coalesce(v_j ->> 'fechada_sem_data', 'sem a chave'));
  SELECT count(*), sum(quantidade), sum(liquido_cents) INTO v_linhas, v_qtd, v_total FROM pag;
  -- cash 100, pix 200, credit 350, debit 0, sem método 1000
  PERFORM pg_temp.confere(v_linhas = 5, 'deveriam ser 5 métodos, vieram ' || v_linhas);
  PERFORM pg_temp.confere(v_qtd = 5, 'deveriam ser 5 comandas, vieram ' || v_qtd);
  PERFORM pg_temp.confere(v_total = 1650,
    'pagamentos da semana deveriam somar 1650 (igual ao indicador da semana), veio ' || v_total);
  PERFORM pg_temp.confere((SELECT liquido_cents FROM pag WHERE metodo = 'credit') = 350,
    'crédito: total_cents 350 (já líquido), desconto não subtraído de novo');
  PERFORM pg_temp.confere((SELECT liquido_cents FROM pag WHERE metodo = 'debit') = 0,
    'débito com cupom que cobre tudo: 0');
  PERFORM pg_temp.confere((SELECT liquido_cents FROM pag WHERE metodo IS NULL) = 1000,
    'sem método aparece com metodo nulo');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM pag WHERE metodo = 'cash' AND quantidade > 1),
    'cash: só a de hoje (nem a de 20/11, nem a de amanhã, nem a cancelada, nem a da outra loja)');
END $$;

-- ===== período no futuro, chamado direto: o teto é o instante da consulta, não o _fim
DO $$
DECLARE r record; v_linhas int;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT count(*) INTO v_linhas
    FROM pg_temp.linhas(public.brizu_financeiro_pagamentos(pg_temp.id('loja'), now() + interval '1 day', now() + interval '10 days'));
  SELECT * INTO r FROM public.brizu_financeiro_recebimentos_kpis(pg_temp.id('loja'),
    now() + interval '1 day', now() + interval '1 day', now() + interval '1 day', now() + interval '10 days');
  RESET ROLE;
  PERFORM pg_temp.confere(v_linhas = 0, 'pagamentos no futuro deveriam vir vazios, vieram ' || v_linhas || ' linhas');
  PERFORM pg_temp.confere(r.hoje_cents = 0 AND r.semana_cents = 0 AND r.mes_cents = 0,
    'indicadores no futuro deveriam ser 0, vieram ' || r.hoje_cents || '/' || r.semana_cents || '/' || r.mes_cents);
END $$;

-- ===== contrato do fechamento de verdade: dz23_close_comanda grava total_cents JÁ
-- líquido (subtotal 500, desconto 120 -> total 380); Pagamentos e indicadores
-- somam 380, nunca 260 (desconto subtraído de novo) nem 500
RESET SESSION AUTHORIZATION;
DO $$
DECLARE v_com uuid; r record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.comandas (shop_id, status, total_cents, opened_at)
  VALUES (pg_temp.id('loja'), 'open', 0, now()) RETURNING id INTO v_com;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (v_com, pg_temp.id('loja'), 'other', 'Prova fechamento', 500, 1, 500);
  SET LOCAL session_replication_role = origin;
  SELECT * INTO r FROM public.dz23_close_comanda(pg_temp.id('loja'), v_com, 'other', 120);
  PERFORM pg_temp.confere(r.ok, 'dz23_close_comanda recusou: ' || coalesce(r.reason, '?'));
  PERFORM pg_temp.confere(
    (SELECT c.total_cents = 380 AND c.discount_cents = 120 AND c.status = 'closed'
       FROM public.comandas c WHERE c.id = v_com),
    'dz23_close_comanda deveria gravar total_cents 380 (líquido) e discount_cents 120');
END $$;
-- ===== contrato da comanda ABERTA (R27): total_cents também já é o líquido, e a
-- API não grava desconto nem total direto (só dz23_close_comanda, SECURITY DEFINER)
DO $$
DECLARE v_com uuid; v_total int;
BEGIN
  PERFORM pg_temp.confere(
    NOT has_column_privilege('authenticated', 'public.comandas', 'discount_cents', 'UPDATE')
    AND NOT has_column_privilege('authenticated', 'public.comandas', 'total_cents', 'UPDATE')
    AND NOT has_column_privilege('authenticated', 'public.comandas', 'discount_cents', 'INSERT')
    AND NOT has_column_privilege('authenticated', 'public.comandas', 'total_cents', 'INSERT'),
    'authenticated não pode gravar discount_cents nem total_cents de comandas');
  -- com os gatilhos de comanda_items ligados (sem replica): itens 300 + 200
  INSERT INTO public.comandas (shop_id, status, total_cents, opened_at)
  VALUES (pg_temp.id('loja'), 'open', 0, now()) RETURNING id INTO v_com;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (v_com, pg_temp.id('loja'), 'other', 'R27 a', 300, 1, 300),
         (v_com, pg_temp.id('loja'), 'other', 'R27 b', 200, 1, 200);
  SELECT total_cents INTO v_total FROM public.comandas WHERE id = v_com;
  PERFORM pg_temp.confere(v_total = 500, 'aberta sem desconto: total 500, veio ' || v_total);
  -- desconto gravado por fora (só papel administrativo consegue) entra no próximo recálculo
  UPDATE public.comandas SET discount_cents = 50 WHERE id = v_com;
  DELETE FROM public.comanda_items WHERE comanda_id = v_com AND name = 'R27 b';
  SELECT total_cents INTO v_total FROM public.comandas WHERE id = v_com;
  PERFORM pg_temp.confere(v_total = 250, 'aberta com desconto 50 e item de 300: total 250 (já líquido), veio ' || v_total);
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r record; v_liq bigint;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT liquido_cents INTO v_liq
    FROM pg_temp.linhas(public.brizu_financeiro_pagamentos(pg_temp.id('loja'), now() - interval '1 hour', now() + interval '1 hour'))
   WHERE metodo = 'other';
  SELECT * INTO r FROM public.brizu_financeiro_recebimentos_kpis(pg_temp.id('loja'),
    now() - interval '1 hour', now() - interval '1 hour', now() - interval '1 hour', now() + interval '1 hour');
  RESET ROLE;
  PERFORM pg_temp.confere(v_liq = 380, 'pagamentos do fechamento real deveriam ser 380, veio ' || coalesce(v_liq::text, 'nada'));
  PERFORM pg_temp.confere(r.hoje_cents = 380, 'indicador do fechamento real deveria ser 380, veio ' || r.hoje_cents);
END $$;

-- ===== só a dona: os outros recebem 42501, sem ver nada
DO $$
DECLARE p record; q record; v_soma bigint;
BEGIN
  SELECT * INTO p FROM periodo;
  FOR q IN SELECT * FROM (VALUES ('recep'), ('prof'), ('dona_b'), ('solto')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    BEGIN
      SELECT hoje_cents INTO v_soma
        FROM public.brizu_financeiro_recebimentos_kpis(pg_temp.id('loja'), p.hoje, p.semana, p.mes, p.ate);
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % leu os indicadores da loja A (%)', q.quem, v_soma;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
      PERFORM pg_temp.confere(SQLERRM LIKE '%restrito ao dono%',
        q.quem || ': indicadores negados com a mensagem errada: ' || SQLERRM);
    END;
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    BEGIN
      SELECT sum(liquido_cents) INTO v_soma
        FROM pg_temp.linhas(public.brizu_financeiro_pagamentos(pg_temp.id('loja'), p.semana, p.ate));
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % leu os pagamentos da loja A (%)', q.quem, v_soma;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
      PERFORM pg_temp.confere(SQLERRM LIKE '%restrito ao dono%',
        q.quem || ': pagamentos negados com a mensagem errada: ' || SQLERRM);
    END;
  END LOOP;
  -- a dona de B lê a PRÓPRIA loja normalmente
  PERFORM pg_temp.como(pg_temp.id('dona_b'));
  SELECT hoje_cents INTO v_soma
    FROM public.brizu_financeiro_recebimentos_kpis(pg_temp.id('loja_b'), p.hoje, p.semana, p.mes, p.ate);
  RESET ROLE;
  PERFORM pg_temp.confere(v_soma = 5000, 'dona B deveria ver 5000 na própria loja, veio ' || v_soma);
END $$;

-- ===== anon: sem EXECUTE (nem chega à regra da dona)
DO $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM periodo;
  PERFORM pg_temp.anonimo();
  BEGIN
    PERFORM public.brizu_financeiro_pagamentos(pg_temp.id('loja'), p.semana, p.ate);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: anon executou brizu_financeiro_pagamentos';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    PERFORM pg_temp.confere(SQLERRM LIKE 'permission denied%', 'anon: ' || SQLERRM);
  END;
END $$;

-- ===== período inválido: 22023
DO $$
DECLARE p record; c record;
BEGIN
  SELECT * INTO p FROM periodo;
  FOR c IN SELECT * FROM (VALUES
      ('pagamentos: fim antes do início', 'P', p.ate, p.semana),
      ('pagamentos: fim igual ao início', 'P', p.ate, p.ate),
      ('pagamentos: mais de 367 dias', 'P', p.ate - interval '368 days', p.ate),
      ('pagamentos: início nulo', 'P', NULL::timestamptz, p.ate)
    ) AS t(caso, qual, ini, fim) LOOP
    PERFORM pg_temp.como(pg_temp.id('dona'));
    BEGIN
      PERFORM public.brizu_financeiro_pagamentos(pg_temp.id('loja'), c.ini, c.fim);
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % foi aceito', c.caso;
    EXCEPTION WHEN invalid_parameter_value THEN
      RESET ROLE;
    END;
  END LOOP;
  -- um ano civil inteiro no relógio da loja cabe
  PERFORM pg_temp.como(pg_temp.id('dona'));
  PERFORM public.brizu_financeiro_pagamentos(pg_temp.id('loja'),
    '2026-01-01 03:00:00+00', '2027-01-01 03:00:00+00');
  RESET ROLE;
  FOR c IN SELECT * FROM (VALUES
      ('indicadores: hoje depois do fim', p.ate, p.semana, p.mes, p.ate),
      ('indicadores: mês com mais de 45 dias', p.hoje, p.semana, p.mes - interval '50 days', p.ate),
      ('indicadores: fim nulo', p.hoje, p.semana, p.mes, NULL::timestamptz)
    ) AS t(caso, hoje, semana, mes, ate) LOOP
    PERFORM pg_temp.como(pg_temp.id('dona'));
    BEGIN
      PERFORM public.brizu_financeiro_recebimentos_kpis(pg_temp.id('loja'), c.hoje, c.semana, c.mes, c.ate);
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % foi aceito', c.caso;
    EXCEPTION WHEN invalid_parameter_value THEN
      RESET ROLE;
    END;
  END LOOP;
END $$;

-- ===== comanda fechada SEM data: aparece em fechada_sem_data e não muda as somas
RESET SESSION AUTHORIZATION;
DO $$
DECLARE v_sem uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.comandas (shop_id, status, payment_method, total_cents, closed_at)
  VALUES (pg_temp.id('loja'), 'closed', 'cash', 7000, NULL) RETURNING id INTO v_sem;
  INSERT INTO ids VALUES ('sem_data', v_sem);
  SET LOCAL session_replication_role = origin;
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE p record; r record;
BEGIN
  SELECT * INTO p FROM periodo;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.brizu_financeiro_recebimentos_kpis(pg_temp.id('loja'), p.hoje, p.semana, p.mes, p.ate);
  RESET ROLE;
  PERFORM pg_temp.confere(r.fechada_sem_data = pg_temp.id('sem_data'),
    'fechada_sem_data deveria ser a comanda sem data, veio ' || coalesce(r.fechada_sem_data::text, 'nulo'));
  PERFORM pg_temp.confere(r.hoje_cents = 1100, 'a comanda sem data não entra em hoje');
END $$;

-- ===== Pagamentos também sinaliza a comanda fechada sem data (R25, 20261124002180):
-- com linhas no período e com ZERO linhas no período (o sinal não depende delas)
DO $$
DECLARE p record; v_com jsonb; v_vazio jsonb;
BEGIN
  SELECT * INTO p FROM periodo;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  v_com := public.brizu_financeiro_pagamentos(pg_temp.id('loja'), p.semana, p.ate);
  v_vazio := public.brizu_financeiro_pagamentos(pg_temp.id('loja'),
    '2020-01-01 03:00:00+00', '2020-02-01 03:00:00+00');
  RESET ROLE;
  PERFORM pg_temp.confere((v_com ->> 'fechada_sem_data')::uuid = pg_temp.id('sem_data'),
    'pagamentos com linhas: fechada_sem_data deveria ser a comanda sem data, veio '
      || coalesce(v_com ->> 'fechada_sem_data', 'nulo'));
  PERFORM pg_temp.confere(jsonb_array_length(v_com -> 'linhas') = 5,
    'pagamentos com linhas: as 5 linhas continuam vindo junto do sinal');
  PERFORM pg_temp.confere(v_vazio -> 'linhas' = '[]'::jsonb,
    'pagamentos sem nenhuma comanda no período: linhas deveria ser [], veio ' || coalesce(v_vazio ->> 'linhas', 'nulo'));
  PERFORM pg_temp.confere((v_vazio ->> 'fechada_sem_data')::uuid = pg_temp.id('sem_data'),
    'pagamentos sem linhas: o sinal deveria vir mesmo assim, veio ' || coalesce(v_vazio ->> 'fechada_sem_data', 'nulo'));
END $$;

-- ===== lista de Recebimentos pela RPC só da dona (R24 B, 20261124002680)
RESET SESSION AUTHORIZATION;
-- a sócia (membro com papel 'owner') vê o mesmo que a dona, desde a 20261124003153. A gerente e a
-- ex-dona não. A ex-dona nasce como na vida real: era shops.owner_id e membro 'owner', e a
-- plataforma trocou a dona da loja; o gatilho da 20261124003158 tira a linha dela da equipe
DO $$
DECLARE v_gerente uuid := gen_random_uuid(); v_ex uuid := gen_random_uuid(); v_socia uuid := gen_random_uuid();
        v_dona uuid := pg_temp.id('dona');
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_gerente, 'prova-fin-gerente-' || v_gerente || '@teste.invalid', now()),
    (v_ex, 'prova-fin-exdona-' || v_ex || '@teste.invalid', now()),
    (v_socia, 'prova-fin-socia-' || v_socia || '@teste.invalid', now());
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (pg_temp.id('loja'), v_gerente, 'manager'), (pg_temp.id('loja'), v_ex, 'owner'), (pg_temp.id('loja'), v_socia, 'owner')
  ON CONFLICT DO NOTHING;
  UPDATE public.shops SET owner_id = v_ex WHERE id = pg_temp.id('loja');
  INSERT INTO ids VALUES ('gerente', v_gerente), ('ex_dona', v_ex), ('socia', v_socia);
  SET LOCAL session_replication_role = origin;
  -- com os gatilhos ligados, como platformChangeShopOwner
  UPDATE public.shops SET owner_id = v_dona WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = v_ex),
    'a ex-dona deveria sair da equipe na troca de dona');
  PERFORM pg_temp.confere((SELECT count(*) = 2 FROM public.shop_members
      WHERE shop_id = pg_temp.id('loja') AND user_id IN (v_dona, v_socia) AND role = 'owner'),
    'a dona e a sócia deveriam continuar na equipe');
  -- atualizar a loja sem trocar a dona não tira ninguém
  UPDATE public.shops SET owner_id = v_dona, name = 'Prova Fin A' WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = v_dona),
    'a dona não sai quando a loja não troca de dona');
END $$;
CREATE TEMP TABLE lista_esperada (pos int, id uuid, cliente text) ON COMMIT DROP;
CREATE TEMP TABLE lista_lida (pos int, id uuid, cliente text) ON COMMIT DROP;
GRANT SELECT, INSERT, DELETE ON lista_esperada, lista_lida TO PUBLIC;
DO $$
DECLARE v_cli uuid; v_cli_b uuid; v_aberta uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  -- cliente da loja A na comanda aberta; cliente da loja B pendurado numa comanda
  -- da loja A (dado inconsistente): o nome da outra loja NÃO pode aparecer
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja'), 'Cliente A', '+5511911110000')
    RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id('loja_b'), 'Cliente de B', '+5511922220000')
    RETURNING id INTO v_cli_b;
  SELECT c.id INTO v_aberta FROM public.comandas c
   WHERE c.shop_id = pg_temp.id('loja') AND c.status = 'open' ORDER BY c.opened_at LIMIT 1;
  UPDATE public.comandas SET client_id = v_cli WHERE id = v_aberta;
  UPDATE public.comandas SET client_id = v_cli_b
   WHERE id = (SELECT c.id FROM public.comandas c WHERE c.shop_id = pg_temp.id('loja') AND c.status = 'canceled' LIMIT 1);
  -- aberta antes da janela (_desde): não pode aparecer na lista
  INSERT INTO public.comandas (shop_id, status, payment_method, total_cents, opened_at)
  VALUES (pg_temp.id('loja'), 'canceled', 'cash', 4400, '2019-06-01 15:00:00+00');
  SET LOCAL session_replication_role = origin;
  -- a verdade, lida como admin: loja A, abertas desde 1/1/2020, (opened_at, id) decrescente
  INSERT INTO lista_esperada
    SELECT row_number() OVER (ORDER BY c.opened_at DESC, c.id DESC), c.id,
           CASE WHEN c.client_id = v_cli THEN 'Cliente A' END
      FROM public.comandas c
     WHERE c.shop_id = pg_temp.id('loja') AND c.opened_at >= '2020-01-01 03:00:00+00';
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE v_todas int; v_cur_em timestamptz; v_cur_id uuid; v_n int := 0; r record; v_pagina int;
BEGIN
  PERFORM pg_temp.como(pg_temp.id('dona'));
  -- página única
  INSERT INTO lista_lida
    SELECT row_number() OVER (), x.id, x.cliente
      FROM public.brizu_financeiro_recebimentos_lista(pg_temp.id('loja'), '2020-01-01 03:00:00+00', NULL, NULL, 1000) x;
  RESET ROLE;
  SELECT count(*) INTO v_todas FROM lista_esperada;
  PERFORM pg_temp.confere(v_todas >= 10, 'a loja A deveria ter ao menos 10 comandas na janela, tem ' || v_todas);
  PERFORM pg_temp.confere(
    NOT EXISTS (SELECT 1 FROM lista_esperada e FULL JOIN lista_lida l USING (pos)
                 WHERE e.id IS DISTINCT FROM l.id OR e.cliente IS DISTINCT FROM l.cliente),
    'a lista da RPC deveria ser igual à verdade (mesma ordem, mesmo cliente, sem o cliente da loja B)');
  -- páginas de 3 pelo cursor (opened_at, id): várias comandas têm o MESMO opened_at
  DELETE FROM lista_lida;
  LOOP
    PERFORM pg_temp.como(pg_temp.id('dona'));
    v_pagina := 0;
    FOR r IN SELECT * FROM public.brizu_financeiro_recebimentos_lista(
               pg_temp.id('loja'), '2020-01-01 03:00:00+00', v_cur_em, v_cur_id, 3) LOOP
      v_n := v_n + 1; v_pagina := v_pagina + 1;
      INSERT INTO lista_lida VALUES (v_n, r.id, r.cliente);
      v_cur_em := r.opened_at; v_cur_id := r.id;
    END LOOP;
    RESET ROLE;
    EXIT WHEN v_pagina = 0;
    PERFORM pg_temp.confere(v_n <= v_todas, 'a paginação passou do total (repetiu linha)');
  END LOOP;
  PERFORM pg_temp.confere(
    NOT EXISTS (SELECT 1 FROM lista_esperada e FULL JOIN lista_lida l USING (pos)
                 WHERE e.id IS DISTINCT FROM l.id),
    'paginando de 3 em 3 pelo cursor deveria dar a mesma lista, sem repetir nem pular (empates no opened_at)');
END $$;
-- a sócia lê o mesmo que a dona nas quatro rotinas
DO $$
DECLARE quem text; p record; v text; v_dona text;
BEGIN
  SELECT * INTO p FROM periodo;
  FOREACH quem IN ARRAY ARRAY['dona', 'socia'] LOOP
    PERFORM pg_temp.como(pg_temp.id(quem));
    SELECT concat_ws(' | ',
      (SELECT to_jsonb(k) FROM public.brizu_financeiro_recebimentos_kpis(pg_temp.id('loja'), p.hoje, p.semana, p.mes, p.ate) k),
      public.brizu_financeiro_pagamentos(pg_temp.id('loja'), p.semana, p.ate),
      (SELECT jsonb_agg(l) FROM public.brizu_financeiro_recebimentos_lista(pg_temp.id('loja'), '2020-01-01 03:00:00+00', NULL, NULL, 1000) l),
      (SELECT to_jsonb(r) FROM public.brizu_sofia_receita_atendimentos(pg_temp.id('loja'), now() - interval '30 days') r)) INTO v;
    RESET ROLE;
    IF quem = 'dona' THEN v_dona := v; END IF;
  END LOOP;
  PERFORM pg_temp.confere(v_dona LIKE '%"semana_cents": 1650%', 'a dona deveria ver os indicadores');
  PERFORM pg_temp.confere(v = v_dona, 'a sócia deveria ver o mesmo que a dona, veio ' || left(coalesce(v, 'nulo'), 300));
END $$;
-- quem não é a dona: 42501; parâmetros inválidos: 22023
DO $$
DECLARE q record; c record;
BEGIN
  FOR q IN SELECT * FROM (VALUES ('gerente'), ('ex_dona'), ('recep'), ('prof'), ('dona_b'), ('solto')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    BEGIN
      PERFORM public.brizu_financeiro_recebimentos_lista(pg_temp.id('loja'), '2020-01-01 03:00:00+00', NULL, NULL, 10);
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % leu a lista de recebimentos da loja A', q.quem;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
      PERFORM pg_temp.confere(SQLERRM LIKE '%restrito ao dono%', q.quem || ': lista negada com a mensagem errada: ' || SQLERRM);
    END;
  END LOOP;
  FOR c IN SELECT * FROM (VALUES
      ('limite 0', '2020-01-01 03:00:00+00'::timestamptz, NULL::timestamptz, NULL::uuid, 0),
      ('limite 1001', '2020-01-01 03:00:00+00'::timestamptz, NULL, NULL, 1001),
      ('limite nulo', '2020-01-01 03:00:00+00'::timestamptz, NULL, NULL, NULL),
      ('desde nulo', NULL, NULL, NULL, 10),
      ('cursor só com o instante', '2020-01-01 03:00:00+00'::timestamptz, now(), NULL, 10),
      ('cursor só com o id', '2020-01-01 03:00:00+00'::timestamptz, NULL, gen_random_uuid(), 10)
    ) AS t(caso, desde, cur_em, cur_id, limite) LOOP
    PERFORM pg_temp.como(pg_temp.id('dona'));
    BEGIN
      PERFORM public.brizu_financeiro_recebimentos_lista(pg_temp.id('loja'), c.desde, c.cur_em, c.cur_id, c.limite);
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: lista aceitou %', c.caso;
    EXCEPTION WHEN invalid_parameter_value THEN
      RESET ROLE;
    END;
  END LOOP;
END $$;

-- ===== Sofia: faturamento só da dona, pela RPC (R24 C, 20261124002680)
-- query_payments -> brizu_financeiro_pagamentos (2160/2180);
-- query_financial -> brizu_sofia_receita_atendimentos (nova). A dona é
-- conferida no IF e de novo dentro da instrução da leitura; gerente, ex-dona,
-- recepção, profissional, dona de outra loja e quem não é da loja: 42501.
RESET SESSION AUTHORIZATION;
CREATE TEMP TABLE sofia_desde (desde timestamptz) ON COMMIT DROP;
INSERT INTO sofia_desde VALUES (now() - interval '6 hours');
GRANT SELECT ON sofia_desde TO PUBLIC;
DO $$
BEGIN
  PERFORM pg_temp.confere(
    NOT has_function_privilege('anon', 'public.brizu_sofia_receita_atendimentos(uuid, timestamptz)', 'EXECUTE'),
    'anon executa brizu_sofia_receita_atendimentos');
  PERFORM pg_temp.confere(
    has_function_privilege('authenticated', 'public.brizu_sofia_receita_atendimentos(uuid, timestamptz)', 'EXECUTE'),
    'authenticated sem EXECUTE em brizu_sofia_receita_atendimentos');

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at, status, price) VALUES
    (pg_temp.id('loja'), gen_random_uuid(), gen_random_uuid(), now() - interval '2 hours', now() - interval '90 minutes', 'completed', 50.00),
    (pg_temp.id('loja'), gen_random_uuid(), gen_random_uuid(), now() - interval '1 hour', now() - interval '30 minutes', 'completed', 70.50),
    -- fora: cancelado, antes do período, outra loja
    (pg_temp.id('loja'), gen_random_uuid(), gen_random_uuid(), now() - interval '1 hour', now() - interval '30 minutes', 'canceled', 999),
    (pg_temp.id('loja'), gen_random_uuid(), gen_random_uuid(), now() - interval '10 hours', now() - interval '9 hours', 'completed', 300),
    (pg_temp.id('loja_b'), gen_random_uuid(), gen_random_uuid(), now() - interval '1 hour', now() - interval '30 minutes', 'completed', 800);
  SET LOCAL session_replication_role = origin;
END $$;
SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE r record; d timestamptz; q record; c record;
BEGIN
  SELECT desde INTO d FROM sofia_desde;
  PERFORM pg_temp.como(pg_temp.id('dona'));
  SELECT * INTO r FROM public.brizu_sofia_receita_atendimentos(pg_temp.id('loja'), d);
  PERFORM pg_temp.confere(r.concluidos = 2 AND r.receita = 120.50,
    'receita da Sofia para a dona: ' || row_to_json(r)::text);
  RESET ROLE;

  FOR q IN SELECT * FROM (VALUES ('gerente'), ('ex_dona'), ('recep'), ('prof'), ('dona_b'), ('solto')) AS t(quem) LOOP
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    BEGIN
      PERFORM public.brizu_financeiro_pagamentos(pg_temp.id('loja'), d, now() + interval '1 minute');
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % leu os pagamentos da loja A (query_payments)', q.quem;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
      PERFORM pg_temp.confere(SQLERRM LIKE '%restrito ao dono%', q.quem || ': pagamentos negados com a mensagem errada: ' || SQLERRM);
    END;
    PERFORM pg_temp.como(pg_temp.id(q.quem));
    BEGIN
      PERFORM public.brizu_sofia_receita_atendimentos(pg_temp.id('loja'), d);
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: % leu a receita da Sofia da loja A', q.quem;
    EXCEPTION WHEN insufficient_privilege THEN
      RESET ROLE;
      PERFORM pg_temp.confere(SQLERRM LIKE '%restrito ao dono%', q.quem || ': receita negada com a mensagem errada: ' || SQLERRM);
    END;
  END LOOP;

  FOR c IN SELECT * FROM (VALUES ('desde nulo', NULL::timestamptz), ('mais de 180 dias', now() - interval '200 days')) AS t(caso, desde) LOOP
    PERFORM pg_temp.como(pg_temp.id('dona'));
    BEGIN
      PERFORM public.brizu_sofia_receita_atendimentos(pg_temp.id('loja'), c.desde);
      RESET ROLE;
      RAISE EXCEPTION 'FALHOU: receita da Sofia aceitou %', c.caso;
    EXCEPTION WHEN invalid_parameter_value THEN
      RESET ROLE;
    END;
  END LOOP;
END $$;

-- ===== a dona de OUTRA loja não recebe o sinal da loja A (nem nada dela): 42501
DO $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM periodo;
  PERFORM pg_temp.como(pg_temp.id('dona_b'));
  BEGIN
    PERFORM public.brizu_financeiro_pagamentos(pg_temp.id('loja'), p.semana, p.ate);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: dona_b leu o jsonb de pagamentos da loja A';
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
  END;
END $$;

ROLLBACK;
