-- PLANO-BRIZU R63 (migração 20261124003154): as contas de Relatórios feitas no banco.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de uma
-- sessão authenticator: com session_user = postgres, brizu_dona_da_loja libera quem pergunta).
--
-- Semente: 1.500 clientes e 3.200 atendimentos concluídos no período, mais cancelados e faltas,
-- 1.100 receitas e 1.050 despesas (tudo passa das 1.000 linhas em que a API corta), atendimentos
-- na borda do dia da loja, histórico antigo de clientes perdidos e outra loja. A loja C tem uma
-- comanda com desconto fechada no mês seguinte e outra com parte paga online.
-- Prova: cada conta igual à soma direta; o livro e os atendimentos não se misturam; só a dona e a
-- sócia leem.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE esperado (chave text PRIMARY KEY, valor jsonb NOT NULL) ON COMMIT DROP;
GRANT SELECT ON ids, esperado TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio jsonb, _certo jsonb) RETURNS void LANGUAGE plpgsql AS $f$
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
  n text; v_loja uuid; v_loja_b uuid; v_loja_c uuid; v_servico_c uuid; v_prof_c uuid; v_at uuid; v_comanda uuid; v_servicos uuid[]; v_profs uuid[]; v_clientes uuid[]; v_cliente_b uuid; v_servico_b uuid; v_prof_b uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona','socia','dona_b','dona_c','admin','gerente','recepcao','profissional','cliente','exmembro','plataforma','solto'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  INSERT INTO auth.users (id, email) SELECT i.id, 'prova-relatorio-' || i.id || '@teste.invalid' FROM ids i;
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Relatório A', 'prova-relatorio-a-' || replace(pg_temp.id('dona')::text, '-', ''),
          'active', now() + interval '10 days') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Relatório B', 'prova-relatorio-b-' || replace(pg_temp.id('dona_b')::text, '-', ''),
          'active', now() + interval '10 days') RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'),
    (v_loja, pg_temp.id('profissional'), 'professional'), (v_loja_b, pg_temp.id('dona_b'), 'owner')
  ON CONFLICT DO NOTHING;
  -- foi sócia e saiu
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, pg_temp.id('exmembro'), 'owner');
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('exmembro');
  -- 7 serviços e 12 profissionais: os rankings mostram 5 e 10
  WITH s AS (INSERT INTO public.services (shop_id, name) SELECT v_loja, 'Serviço ' || g FROM generate_series(1, 7) g RETURNING id, name)
  SELECT array_agg(s.id ORDER BY s.name) INTO v_servicos FROM s;
  WITH p AS (INSERT INTO public.professionals (shop_id, name) SELECT v_loja, 'Prof ' || lpad(g::text, 2, '0') FROM generate_series(1, 12) g RETURNING id, name)
  SELECT array_agg(p.id ORDER BY p.name) INTO v_profs FROM p;
  -- 1.500 clientes: 1.100 nascidos em março de 2025 (o período), o resto antes
  WITH c AS (INSERT INTO public.clients (shop_id, name, phone, created_at)
             SELECT v_loja, 'Cliente ' || lpad(g::text, 4, '0'), '+55119000' || lpad(g::text, 5, '0'),
                    CASE WHEN g <= 1100 THEN timestamptz '2025-03-01 03:00:00+00' + (g % 31) * interval '1 day'
                         ELSE timestamptz '2025-03-01 02:59:59+00' END
               FROM generate_series(1, 1500) g RETURNING id, name)
  SELECT array_agg(c.id ORDER BY c.name) INTO v_clientes FROM c;
  INSERT INTO public.services (shop_id, name) VALUES (v_loja_b, 'De B') RETURNING id INTO v_servico_b;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja_b, 'De B') RETURNING id INTO v_prof_b;
  UPDATE public.clients SET auth_user_id = pg_temp.id('cliente') WHERE id = v_clientes[1];
  INSERT INTO public.clients (shop_id, name, phone, created_at) VALUES (v_loja_b, 'De B', '+5511900099999', '2025-03-10 12:00:00+00') RETURNING id INTO v_cliente_b;

  -- 3.200 concluídos no período, de 1.200 clientes, com preço de centavos quebrados
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT v_loja, v_profs[1 + g % 12], v_servicos[1 + g % 7], v_clientes[1 + g % 1200],
         -- um a cada 13 minutos, de 5: nenhum se sobrepõe (a agenda recusa)
         timestamptz '2025-03-01 03:00:00+00' + g * interval '13 minutes',
         timestamptz '2025-03-01 03:05:00+00' + g * interval '13 minutes',
         'completed', 40 + g * 0.01
    FROM generate_series(1, 3200) g;
  -- 170 cancelados, 90 faltas e 40 pendentes: entram nas quantidades, nunca no dinheiro
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT v_loja, v_profs[1], v_servicos[1], v_clientes[1500], timestamptz '2025-03-01 03:06:00+00' + g * interval '13 minutes',
         timestamptz '2025-03-01 03:11:00+00' + g * interval '13 minutes',
         (CASE WHEN g <= 170 THEN 'canceled' WHEN g <= 260 THEN 'no_show' ELSE 'pending' END)::public.appointment_status, 777
    FROM generate_series(1, 300) g;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price) VALUES
    -- bordas do período no relógio da loja (UTC-3): 31/3 às 23:30 entra; 1/4 às 00:00 e 28/2 às 23:59 não
    (v_loja, v_profs[1], v_servicos[1], v_clientes[1], '2025-04-01 02:30:00+00', '2025-04-01 02:50:00+00', 'completed', 11.11),
    (v_loja, v_profs[1], v_servicos[1], v_clientes[1], '2025-04-01 03:00:00+00', '2025-04-01 03:30:00+00', 'completed', 22.22),
    (v_loja, v_profs[1], v_servicos[1], v_clientes[1], '2025-03-01 02:59:00+00', '2025-03-01 03:00:00+00', 'completed', 33.33),
    -- sem cliente e de graça: conta como concluído, não como cliente
    (v_loja, v_profs[2], v_servicos[2], NULL, '2025-03-30 15:00:00+00', '2025-03-30 16:00:00+00', 'completed', 0),
    -- preço inválido conta como 0 e não derruba o relatório, concluído ou não
    (v_loja, v_profs[2], v_servicos[2], NULL, '2025-03-30 17:00:00+00', '2025-03-30 18:00:00+00', 'canceled', 'NaN'),
    (v_loja, v_profs[2], v_servicos[2], v_clientes[1], '2025-03-30 19:00:00+00', '2025-03-30 20:00:00+00', 'completed', 'NaN'),
    (v_loja, v_profs[2], v_servicos[2], v_clientes[1], '2025-03-30 21:00:00+00', '2025-03-30 22:00:00+00', 'completed', 'Infinity'),
    (v_loja_b, v_prof_b, v_servico_b, v_cliente_b, '2025-03-20 15:00:00+00', '2025-03-20 16:00:00+00', 'completed', 5000);
  -- 200 clientes com visita há menos de 90 dias (não perdidos), fora do período
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  SELECT v_loja, v_profs[3], v_servicos[3], v_clientes[g], now() - interval '89 days' + g * interval '6 minutes',
         now() - interval '89 days' + g * interval '6 minutes' + interval '5 minutes', 'completed', 60
    FROM generate_series(1101, 1300) g;

  -- o livro: 1.100 receitas e 1.050 despesas em março, e as vizinhas de fora
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date)
  SELECT v_loja, 'income', 1000 + g, date '2025-03-01' + g % 31 FROM generate_series(1, 1100) g;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date)
  SELECT v_loja, 'expense', 300 + g, date '2025-03-01' + g % 31 FROM generate_series(1, 1050) g;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date) VALUES
    (v_loja, 'income', 9000001, '2025-02-28'), (v_loja, 'income', 9000002, '2025-04-01'), (v_loja_b, 'income', 9000003, '2025-03-10');

  -- loja C: a receita entra no livro no dia em que a comanda fecha, com o desconto; o ranking segue o
  -- preço e o dia do atendimento
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_c'), 'Prova Relatório C', 'prova-relatorio-c-' || replace(pg_temp.id('dona_c')::text, '-', ''),
          'active', now() + interval '10 days') RETURNING id INTO v_loja_c;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja_c, pg_temp.id('dona_c'), 'owner') ON CONFLICT DO NOTHING;
  INSERT INTO public.services (shop_id, name) VALUES (v_loja_c, 'De C') RETURNING id INTO v_servico_c;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja_c, 'De C') RETURNING id INTO v_prof_c;
  -- atendido em 31/3 por 100,00; comanda fechada em 2/4 com 20,00 de desconto
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at, status, price)
  VALUES (v_loja_c, v_prof_c, v_servico_c, '2025-03-31 15:00:00+00', '2025-03-31 16:00:00+00', 'completed', 100) RETURNING id INTO v_at;
  INSERT INTO public.comandas (shop_id, appointment_id, professional_id, status, payment_method, total_cents, discount_cents, closed_at)
  VALUES (v_loja_c, v_at, v_prof_c, 'closed', 'pix', 8000, 2000, '2025-04-02 15:00:00+00') RETURNING id INTO v_comanda;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date, appointment_id, comanda_id)
  VALUES (v_loja_c, 'income', 8000, '2025-04-02', v_at, v_comanda);
  -- atendido e fechado em 10/3 por 60,00, com 25,00 já pagos online: a receita é 60,00, não 85,00 nem 35,00
  INSERT INTO public.appointments (shop_id, professional_id, service_id, starts_at, ends_at, status, price)
  VALUES (v_loja_c, v_prof_c, v_servico_c, '2025-03-10 15:00:00+00', '2025-03-10 16:00:00+00', 'completed', 60) RETURNING id INTO v_at;
  INSERT INTO public.comandas (shop_id, appointment_id, professional_id, status, payment_method, total_cents, pago_online_cents, closed_at)
  VALUES (v_loja_c, v_at, v_prof_c, 'closed', 'pix', 6000, 2500, '2025-03-10 16:00:00+00') RETURNING id INTO v_comanda;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, pago_online_cents, entry_date, appointment_id, comanda_id)
  VALUES (v_loja_c, 'income', 6000, 2500, '2025-03-10', v_at, v_comanda);

  INSERT INTO ids VALUES ('loja', v_loja), ('loja_b', v_loja_b), ('loja_c', v_loja_c);
  -- a referência, tirada da semente (não das tabelas)
  INSERT INTO esperado
  SELECT 'atendimentos', jsonb_build_object('total', 3200 + 300 + 5, 'concluidos', 3204, 'cancelados', 171, 'faltas', 90,
           'concluidos_centavos', (SELECT sum(4000 + g) FROM generate_series(1, 3200) g) + 1111)
  UNION ALL
  SELECT 'livro', jsonb_build_object('receitas_centavos', (SELECT sum(1000 + g) FROM generate_series(1, 1100) g),
           'despesas_centavos', (SELECT sum(300 + g) FROM generate_series(1, 1050) g), 'devolucoes_centavos', 0)
  UNION ALL
  SELECT 'servicos', jsonb_agg(jsonb_build_object('nome', 'Serviço ' || x.s, 'quantidade', x.q, 'centavos', x.c) ORDER BY x.c DESC)
    FROM (SELECT t.s, count(*) AS q, sum(t.c) AS c
            FROM (SELECT 1 + g % 7 AS s, 4000 + g AS c FROM generate_series(1, 3200) g
                  UNION ALL SELECT 1, 1111 UNION ALL SELECT 2, 0 FROM generate_series(1, 3)) t
           GROUP BY t.s ORDER BY 3 DESC LIMIT 5) x
  UNION ALL
  SELECT 'profissionais', jsonb_agg(jsonb_build_object('nome', 'Prof ' || lpad(x.p::text, 2, '0'), 'quantidade', x.q, 'centavos', x.c) ORDER BY x.c DESC)
    FROM (SELECT t.p, count(*) AS q, sum(t.c) AS c
            FROM (SELECT 1 + g % 12 AS p, 4000 + g AS c FROM generate_series(1, 3200) g
                  UNION ALL SELECT 1, 1111 UNION ALL SELECT 2, 0 FROM generate_series(1, 3)) t
           GROUP BY t.p ORDER BY 3 DESC LIMIT 10) x
  UNION ALL
  SELECT 'clientes', jsonb_build_object('total', 1500, 'novos', 1100, 'com_historico', count(*),
           'voltaram', count(*) FILTER (WHERE h.v >= 2), 'perdidos', count(*) FILTER (WHERE NOT h.recente),
           'gasto_medio_centavos', round(avg(h.gasto)))
    FROM (SELECT t.k, count(*) AS v, sum(t.c) AS gasto, bool_or(t.recente) AS recente
            FROM (SELECT 1 + g % 1200 AS k, 4000 + g AS c, false AS recente FROM generate_series(1, 3200) g
                  UNION ALL SELECT 1, 1111, false UNION ALL SELECT 1, 2222, false UNION ALL SELECT 1, 3333, false
                  UNION ALL SELECT 1, 0, false FROM generate_series(1, 2)
                  UNION ALL SELECT g, 6000, true FROM generate_series(1101, 1300) g) t
           GROUP BY t.k) h;
  SET LOCAL session_replication_role = origin;
END $monta$;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

-- 1) a dona e a sócia: cada bloco igual à conta tirada da semente
DO $contas$
DECLARE quem text; r jsonb; e record;
BEGIN
  FOREACH quem IN ARRAY ARRAY['dona', 'socia'] LOOP
    PERFORM pg_temp.sou(quem);
    r := public.brizu_relatorio_da_loja(pg_temp.id('loja'), '2025-03-01', '2025-03-31');
    FOR e IN SELECT * FROM esperado LOOP
      PERFORM pg_temp.igual(quem || ', ' || e.chave, r->e.chave, e.valor);
    END LOOP;
    PERFORM pg_temp.igual('blocos', to_jsonb((SELECT count(*) FROM jsonb_object_keys(r))), '5');
  END LOOP;
END $contas$;

-- 2) um dia só: as duas pontas entram, no relógio da loja
SELECT pg_temp.sou('dona');
DO $dia$
DECLARE r jsonb := public.brizu_relatorio_da_loja(pg_temp.id('loja'), '2025-04-01', '2025-04-01');
BEGIN
  PERFORM pg_temp.igual('1º de abril', r->'atendimentos'->'concluidos_centavos', '2222');
  PERFORM pg_temp.igual('livro de 1º de abril', r->'livro'->'receitas_centavos', '9000002');
  r := public.brizu_relatorio_da_loja(pg_temp.id('loja'), '2019-01-01', '2019-01-31');
  PERFORM pg_temp.igual('período vazio: atendimentos', r->'atendimentos',
    '{"total": 0, "concluidos": 0, "cancelados": 0, "faltas": 0, "concluidos_centavos": 0}');
  PERFORM pg_temp.igual('período vazio: livro', r->'livro', '{"receitas_centavos": 0, "despesas_centavos": 0, "devolucoes_centavos": 0}');
  PERFORM pg_temp.igual('período vazio: rankings', r->'servicos' || (r->'profissionais'), '[]');
  -- o histórico da loja não depende do período
  PERFORM pg_temp.igual('período vazio: total de clientes', r->'clientes'->'total', '1500');
END $dia$;
SELECT pg_temp.recusa(format('SELECT public.brizu_relatorio_da_loja(%L, NULL, current_date)', pg_temp.id('loja')), '22023', 'relatorio:%');
SELECT pg_temp.recusa(format('SELECT public.brizu_relatorio_da_loja(%L, current_date, NULL)', pg_temp.id('loja')), '22023', 'relatorio:%');
SELECT pg_temp.recusa(format('SELECT public.brizu_relatorio_da_loja(%L, current_date, current_date - 1)', pg_temp.id('loja')), '22023', 'relatorio:%');

-- 3) a dona de B vê só a loja dela
SELECT pg_temp.sou('dona_b');
DO $b$
DECLARE r jsonb := public.brizu_relatorio_da_loja(pg_temp.id('loja_b'), '2025-03-01', '2025-03-31');
BEGIN
  PERFORM pg_temp.igual('atendimentos de B', r->'atendimentos'->'total', '1');
  PERFORM pg_temp.igual('livro de B', r->'livro'->'receitas_centavos', '9000003');
  PERFORM pg_temp.igual('clientes de B', r->'clientes'->'total', '1');
END $b$;

-- 4) desconto em outro mês e parte paga online: cada conta segue a sua origem
SELECT pg_temp.sou('dona_c');
DO $c$
DECLARE r jsonb := public.brizu_relatorio_da_loja(pg_temp.id('loja_c'), '2025-03-01', '2025-03-31');
BEGIN
  PERFORM pg_temp.igual('março de C: serviços pelo preço cheio', r->'atendimentos'->'concluidos_centavos', '16000');
  PERFORM pg_temp.igual('março de C: ranking', r->'servicos', '[{"nome": "De C", "quantidade": 2, "centavos": 16000}]');
  PERFORM pg_temp.igual('março de C: a parte online não soma nem desconta', r->'livro'->'receitas_centavos', '6000');
  r := public.brizu_relatorio_da_loja(pg_temp.id('loja_c'), '2025-04-01', '2025-04-30');
  PERFORM pg_temp.igual('abril de C: nenhum atendimento', r->'atendimentos'->'total', '0');
  PERFORM pg_temp.igual('abril de C: a receita com desconto, no mês em que fechou', r->'livro'->'receitas_centavos', '8000');
END $c$;

-- 5) quem não é a dona não lê nada
DO $papeis$
DECLARE quem text;
BEGIN
  -- a dona e a sócia leem: a recusa seria um erro aqui
  FOREACH quem IN ARRAY ARRAY['dona','socia'] LOOP
    PERFORM pg_temp.sou(quem);
    PERFORM public.brizu_relatorio_da_loja(pg_temp.id('loja'), current_date, current_date);
  END LOOP;
  FOREACH quem IN ARRAY ARRAY['admin','gerente','recepcao','profissional','cliente','exmembro','dona_b','dona_c','plataforma','solto'] LOOP
    PERFORM pg_temp.sou(quem);
    PERFORM pg_temp.recusa(format('SELECT public.brizu_relatorio_da_loja(%L, %L, %L)', pg_temp.id('loja'), '2025-03-01', '2025-03-31'),
      '42501', 'relatorio:%');
  END LOOP;
END $papeis$;
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT pg_temp.recusa(format('SELECT public.brizu_relatorio_da_loja(%L, current_date, current_date)', pg_temp.id('loja')), '42501', 'relatorio:%');
SET LOCAL ROLE anon;
SELECT pg_temp.recusa(format('SELECT public.brizu_relatorio_da_loja(%L, current_date, current_date)', pg_temp.id('loja')), '42501', 'permission denied%');
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $fim$ BEGIN RAISE NOTICE 'relatorio-da-loja: OK'; END $fim$;
ROLLBACK;
