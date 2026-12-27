-- PLANO-BRIZU R63 (migração 20261124003162): "Devoluções" separada no Financeiro e em Relatórios.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de uma sessão
-- authenticator: com session_user = postgres, brizu_dona_da_loja libera quem pergunta).
--
-- Semente, no mês corrente: receita 1.000,00; aluguel 200,00; na categoria "Devoluções", uma despesa
-- lançada à mão de 30,00 e duas devoluções de verdade (40,00 e 10,00); uma devolução de 5,00 sem
-- categoria. No mês anterior: receita de 300,00, que uma das devoluções de hoje devolve.
-- Prova: a devolução é a da coluna, nunca a do nome; o total de despesas não muda; as categorias mais as
-- devoluções fecham com ele; o mês anterior não muda; devolução desfeita some; só a dona e a sócia leem;
-- e as devoluções feitas pelas funções do app (site e balcão) chegam às duas telas.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;
-- hoje o banco só aceita o fuso de Brasília; a conta já lê o da loja, e a prova usa outro (o ROLLBACK devolve a regra)
ALTER TABLE public.shops DROP CONSTRAINT IF EXISTS shops_timezone_unico_chk;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio anyelement, _certo anyelement) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
CREATE FUNCTION pg_temp.recusa(_q text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE _q;
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN;
  END;
  RAISE EXCEPTION 'FALHOU: devia recusar (42501): %', _q;
END $f$;
CREATE FUNCTION pg_temp.sou(_nome text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', (SELECT i.id FROM ids i WHERE i.nome = _nome))::text, true)
$f$;
-- o mês no relógio da loja, calculado sem a rotina
CREATE FUNCTION pg_temp.mes() RETURNS date LANGUAGE sql STABLE AS
  $f$ SELECT to_char(now() AT TIME ZONE 'America/Manaus', 'YYYY-MM-01')::date $f$;
CREATE FUNCTION pg_temp.livro_do_mes() RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT public.brizu_relatorio_da_loja(pg_temp.id('loja'), pg_temp.mes(),
           (pg_temp.mes() + interval '1 month' - interval '1 day')::date)->'livro'
$f$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

DO $monta$
DECLARE
  n text; v_loja uuid; v_loja_b uuid; v_aluguel uuid; v_devolucoes uuid; v_receita uuid; v_antiga uuid; v_de_b uuid;
  v_ultimo date := (pg_temp.mes() + interval '1 month' - interval '1 day')::date;
BEGIN
  FOREACH n IN ARRAY ARRAY['dona','socia','dona_b','admin','gerente','recepcao','profissional','cliente','exmembro','plataforma','solto'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
  END LOOP;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) SELECT i.id, 'prova-devolucoes-' || i.id || '@teste.invalid' FROM ids i;
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Devoluções A', 'prova-devolucoes-a-' || replace(pg_temp.id('dona')::text, '-', ''),
          'active', now() + interval '10 days', 'America/Manaus') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona_b'), 'Prova Devoluções B', 'prova-devolucoes-b-' || replace(pg_temp.id('dona_b')::text, '-', ''),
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
  SET LOCAL session_replication_role = origin;

  INSERT INTO public.finance_categories (shop_id, name, kind) VALUES (v_loja, 'Aluguel', 'expense') RETURNING id INTO v_aluguel;
  INSERT INTO public.finance_categories (shop_id, name, kind) VALUES (v_loja, 'Devoluções', 'expense') RETURNING id INTO v_devolucoes;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date)
  VALUES (v_loja, 'income', 100000, pg_temp.mes()) RETURNING id INTO v_receita;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date)
  VALUES (v_loja, 'income', 30000, pg_temp.mes() - 1) RETURNING id INTO v_antiga;
  INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, entry_date, devolve_receita_id) VALUES
    (v_loja, v_aluguel, 'expense', 20000, pg_temp.mes(), NULL),
    (v_loja, v_devolucoes, 'expense', 3000, pg_temp.mes(), NULL),
    -- as duas pontas do mês; a segunda devolve a receita do mês anterior
    (v_loja, v_devolucoes, 'expense', 4000, pg_temp.mes(), v_receita),
    (v_loja, v_devolucoes, 'expense', 1000, v_ultimo, v_antiga),
    (v_loja, NULL, 'expense', 500, pg_temp.mes(), v_receita),
    -- vizinha de fora: o primeiro dia do mês seguinte
    (v_loja, v_devolucoes, 'expense', 777, v_ultimo + 1, v_receita);
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date)
  VALUES (v_loja_b, 'income', 9000, pg_temp.mes()) RETURNING id INTO v_de_b;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date, devolve_receita_id)
  VALUES (v_loja_b, 'expense', 9000, pg_temp.mes(), v_de_b);
  INSERT INTO ids VALUES ('loja', v_loja), ('loja_b', v_loja_b), ('aluguel', v_aluguel), ('devolucoes', v_devolucoes),
    ('receita', v_receita);
END $monta$;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

-- 1) a dona e a sócia, nas duas telas: a parte devolvida aparece e o total de despesas não muda
DO $telas$
DECLARE quem text; r jsonb;
BEGIN
  FOREACH quem IN ARRAY ARRAY['dona', 'socia'] LOOP
    PERFORM pg_temp.sou(quem);
    r := public.brizu_financeiro_do_mes(pg_temp.id('loja'));
    PERFORM pg_temp.igual(quem || ': o mês', r - 'categorias',
      '{"receitas_centavos": 100000, "despesas_centavos": 28500, "devolucoes_centavos": 5500}'::jsonb);
    PERFORM pg_temp.igual(quem || ': o relatório', pg_temp.livro_do_mes(), r - 'categorias');
  END LOOP;
  -- a categoria "Devoluções" junta a linha à mão (30,00) e as de verdade (50,00), e diz quanto é de cada
  PERFORM pg_temp.igual('categorias',
    (SELECT jsonb_object_agg(coalesce(c->>'nome', 'sem') || ' ' || (c->>'tipo'),
              jsonb_build_array(c->'total_centavos', c->'devolucoes_centavos')) FROM jsonb_array_elements(r->'categorias') c),
    '{"sem income": [100000, 0], "Aluguel expense": [20000, 0], "Devoluções expense": [8000, 5000], "sem expense": [500, 500]}'::jsonb);
  -- o que a tela mostra: categorias sem a devolução, mais as devoluções, fecham com o total de despesas
  PERFORM pg_temp.igual('categorias + devoluções = despesas',
    (SELECT sum((c->>'total_centavos')::bigint - (c->>'devolucoes_centavos')::bigint)::bigint
       FROM jsonb_array_elements(r->'categorias') c WHERE c->>'tipo' = 'expense') + (r->>'devolucoes_centavos')::bigint,
    (r->>'despesas_centavos')::bigint);
  PERFORM pg_temp.igual('devoluções por categoria = devoluções do mês',
    (SELECT sum((c->>'devolucoes_centavos')::bigint)::bigint FROM jsonb_array_elements(r->'categorias') c),
    (r->>'devolucoes_centavos')::bigint);
END $telas$;

-- 2) o mês da receita devolvida não muda; o dia da devolução é que conta
SELECT pg_temp.sou('dona');
SELECT pg_temp.igual('mês anterior',
  public.brizu_relatorio_da_loja(pg_temp.id('loja'), pg_temp.mes() - 1, pg_temp.mes() - 1)->'livro',
  '{"receitas_centavos": 30000, "despesas_centavos": 0, "devolucoes_centavos": 0}'::jsonb);
SELECT pg_temp.igual('primeiro dia do mês seguinte',
  public.brizu_relatorio_da_loja(pg_temp.id('loja'), (pg_temp.mes() + interval '1 month')::date, (pg_temp.mes() + interval '1 month')::date)->'livro',
  '{"receitas_centavos": 0, "despesas_centavos": 777, "devolucoes_centavos": 777}'::jsonb);

-- 3) a outra loja vê só a dela; quem não é dona nem sócia não lê nada
SELECT pg_temp.sou('dona_b');
SELECT pg_temp.igual('loja B', public.brizu_financeiro_do_mes(pg_temp.id('loja_b')) - 'categorias',
  '{"receitas_centavos": 9000, "despesas_centavos": 9000, "devolucoes_centavos": 9000}'::jsonb);
DO $papeis$
DECLARE quem text;
BEGIN
  -- a dona e a sócia leem: a recusa seria um erro aqui
  FOREACH quem IN ARRAY ARRAY['dona','socia'] LOOP
    PERFORM pg_temp.sou(quem);
    PERFORM public.brizu_financeiro_do_mes(pg_temp.id('loja'));
    PERFORM public.brizu_relatorio_da_loja(pg_temp.id('loja'), current_date, current_date);
  END LOOP;
  FOREACH quem IN ARRAY ARRAY['admin','gerente','recepcao','profissional','cliente','exmembro','dona_b','plataforma','solto'] LOOP
    PERFORM pg_temp.sou(quem);
    PERFORM pg_temp.recusa(format('SELECT public.brizu_financeiro_do_mes(%L)', pg_temp.id('loja')));
    PERFORM pg_temp.recusa(format('SELECT public.brizu_relatorio_da_loja(%L, current_date, current_date)', pg_temp.id('loja')));
  END LOOP;
END $papeis$;
SET LOCAL ROLE anon;
SELECT pg_temp.recusa(format('SELECT public.brizu_financeiro_do_mes(%L)', pg_temp.id('loja')));
SELECT pg_temp.recusa(format('SELECT public.brizu_relatorio_da_loja(%L, current_date, current_date)', pg_temp.id('loja')));
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- 4) a devolução desfeita sai do livro e some das duas; a lançada à mão, com o mesmo nome, fica
DELETE FROM public.finance_entries WHERE shop_id = pg_temp.id('loja') AND devolve_receita_id IS NOT NULL;
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT pg_temp.sou('dona');
SELECT pg_temp.igual('sem devolução, o mês', public.brizu_financeiro_do_mes(pg_temp.id('loja')) - 'categorias',
  '{"receitas_centavos": 100000, "despesas_centavos": 23000, "devolucoes_centavos": 0}'::jsonb);
SELECT pg_temp.igual('sem devolução, o relatório', pg_temp.livro_do_mes(),
  '{"receitas_centavos": 100000, "despesas_centavos": 23000, "devolucoes_centavos": 0}'::jsonb);
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- 5) as devoluções de verdade, pelas funções do app: a online (Stripe) e a do balcão, que depois é desfeita
CREATE FUNCTION pg_temp.confere_livro(_quando text, _devolvido bigint) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  -- a venda de 50,00 soma nas receitas; a devolução entra nas despesas e, à parte, em devoluções
  v_certo constant jsonb := jsonb_build_object('receitas_centavos', 105000, 'despesas_centavos', 23000 + _devolvido,
                                               'devolucoes_centavos', _devolvido);
BEGIN
  SET LOCAL SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.sou('dona');
  PERFORM pg_temp.igual(_quando || ', o mês', public.brizu_financeiro_do_mes(pg_temp.id('loja')) - 'categorias', v_certo);
  PERFORM pg_temp.igual(_quando || ', o relatório', pg_temp.livro_do_mes(), v_certo);
  RESET SESSION AUTHORIZATION;
  RESET ROLE;
END $f$;
DO $fluxo$
DECLARE
  v_loja constant uuid := pg_temp.id('loja'); v_cli uuid; v_prof uuid; v_serv uuid; v_ag uuid; v_pag uuid; v_com uuid;
  v_estorno uuid; v_chave constant uuid := gen_random_uuid(); r jsonb; v_ok boolean; v_total integer;
BEGIN
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Prova', '61900000062') RETURNING id INTO v_cli;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Prova Prof') RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte Prova', 50, 30) RETURNING id INTO v_serv;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
  VALUES (v_loja, v_cli, v_prof, v_serv, now() + interval '1 hour', now() + interval '90 minutes', 50, 'confirmed') RETURNING id INTO v_ag;
  -- 30,00 pagos pelo site e 20,00 no balcão
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, method, status, provider, provider_payment_id)
  VALUES (v_loja, v_ag, v_cli, 3000, 0, 'CARD', 'PAID', 'STRIPE', 'pi_prova' || replace(v_ag::text, '-', '')) RETURNING id INTO v_pag;
  INSERT INTO public.comandas (shop_id, client_id, appointment_id, status) VALUES (v_loja, v_cli, v_ag, 'open') RETURNING id INTO v_com;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
  VALUES (v_com, v_loja, 'service', v_serv, 'Corte Prova', 5000, 1, 5000);

  SET LOCAL SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.sou('dona');
  SELECT c.ok, c.total_cents INTO v_ok, v_total FROM public.dz23_close_comanda(v_loja, v_com, 'pix', 0, NULL, NULL, 3000) AS c;
  RESET SESSION AUTHORIZATION;
  RESET ROLE;
  PERFORM pg_temp.igual('a comanda fechou', v_ok, true);
  PERFORM pg_temp.igual('pelo valor certo', v_total, 5000);
  PERFORM pg_temp.confere_livro('vendido', 0);

  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  SELECT e.id INTO v_estorno FROM public.brizu_reservar_estorno(v_pag, 1000, 'prova-separadas-' || v_pag, pg_temp.id('dona'), true) AS e;
  PERFORM public.brizu_aplicar_estorno(v_estorno, 're_' || replace(v_estorno::text, '-', ''), 'succeeded', NULL, NULL,
    'pi_prova' || replace(v_ag::text, '-', ''));
  RESET ROLE;
  PERFORM pg_temp.confere_livro('devolvido pelo site', 1000);

  SET LOCAL SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.sou('dona');
  r := public.brizu_devolver_no_balcao(v_com, 700, 'pix', 'prova', v_chave);
  RESET SESSION AUTHORIZATION;
  RESET ROLE;
  PERFORM pg_temp.igual('devolveu no balcão', r->>'code', NULL::text);
  PERFORM pg_temp.confere_livro('devolvido no balcão', 1700);

  SET LOCAL SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.sou('dona');
  r := public.brizu_desfazer_devolucao(v_chave);
  RESET SESSION AUTHORIZATION;
  RESET ROLE;
  PERFORM pg_temp.igual('desfez a do balcão', r, '{"ok": true}'::jsonb);
  PERFORM pg_temp.confere_livro('balcão desfeito', 1000);
END $fluxo$;

DO $fim$ BEGIN RAISE NOTICE 'devolucoes-separadas: OK'; END $fim$;
ROLLBACK;
