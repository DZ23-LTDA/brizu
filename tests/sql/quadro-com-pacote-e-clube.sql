-- "Formas de pagamento" com pacote e clube (migração 20261124003520), pela API de verdade (roda como supabase_admin; ver
-- scripts/test-db-local.mjs). Prova:
--   o total do quadro é a soma, no livro, das receitas de comanda, de pacote e de clube do período, sem contar nada duas vezes;
--   pacote em duas formas aparece em duas linhas e conta um pacote; "comandas" continua só das comandas;
--   o devolvido é o mesmo de brizu_financeiro_do_mes; fora do período e de outro estabelecimento não entram;
--   lançamento à mão e atendimento sem comanda ficam de fora, como a tela diz; só dona e sócia leem.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

-- quem roda precisa poder trocar de sessão (supabase_admin). Sem isso a prova para aqui, em vez de seguir e culpar outra coisa
SET LOCAL SESSION AUTHORIZATION authenticator;
RESET SESSION AUTHORIZATION;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_msg text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU: %: esperado %, veio %', _msg, _esperado, coalesce(_veio, 'nulo');
  END IF;
END $f$;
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
-- o período de hoje, do relógio da loja, e um minuto à frente
CREATE FUNCTION pg_temp.quadro(_quem text, _de interval DEFAULT '1 hour', _ate interval DEFAULT '-1 minute') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.tenta(_quem, format('SELECT public.brizu_financeiro_pagamentos(%L, %L, %L)', pg_temp.id('loja'), now() - _de, now() - _ate)) $f$;
CREATE FUNCTION pg_temp.linhas(_quadro text) RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(concat_ws(' ', l ->> 'metodo', l ->> 'quantidade', l ->> 'liquido_cents'), ', ' ORDER BY l ->> 'metodo')
    FROM jsonb_array_elements(_quadro::jsonb -> 'linhas') AS l $f$;
CREATE FUNCTION pg_temp.contas(_quadro text) RETURNS text LANGUAGE sql AS $f$
  SELECT concat_ws(' ', q ->> 'comandas', q ->> 'pacotes', q ->> 'pacotes_cents', q ->> 'clube', q ->> 'clube_cents', q ->> 'devolvido_cents')
    FROM (SELECT _quadro::jsonb AS q) AS x $f$;

DO $monta$
DECLARE n text; v uuid; v_loja uuid; v_b uuid; v_cli uuid; v_pac uuid; v_com uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'estranho', 'dona_b'] LOOP
    INSERT INTO ids VALUES (n, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(n), 'prova-quadro-' || pg_temp.id(n) || '@teste.invalid', now());
  END LOOP;
  SET LOCAL session_replication_role = origin;
  FOREACH n IN ARRAY ARRAY['dona', 'dona_b'] LOOP
    INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
    VALUES ('{barbearia}', pg_temp.id(n), 'Prova Quadro', 'prova-quadro-' || replace(pg_temp.id(n)::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v;
    INSERT INTO ids VALUES (CASE n WHEN 'dona' THEN 'loja' ELSE 'loja_b' END, v);
  END LOOP;
  v_loja := pg_temp.id('loja'); v_b := pg_temp.id('loja_b');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('admin'), 'admin'),
    (v_loja, pg_temp.id('gerente'), 'manager'), (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('profissional'), 'professional') ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Prova', '11955550002') RETURNING id INTO v_cli;
  INSERT INTO ids VALUES ('cliente', v_cli);
  INSERT INTO public.services (shop_id, name, price, duration_minutes, active) VALUES (v_loja, 'Corte Prova', 60, 30, true) RETURNING id INTO v;
  INSERT INTO public.service_packages (shop_id, name, total_sessions, price_cents, service_ids) VALUES (v_loja, 'Pacote Prova', 5, 30000, ARRAY[v]) RETURNING id INTO v_pac;
  INSERT INTO ids VALUES ('pacote', v_pac), ('comanda', v_com);

  SET LOCAL session_replication_role = replica;
  -- uma comanda de 50 no Pix, com a receita dela
  INSERT INTO public.comandas (id, shop_id, status, total_cents, payment_method, closed_at) VALUES (v_com, v_loja, 'closed', 5000, 'pix', now());
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, payment_method, comanda_id, entry_date) VALUES (v_loja, 'income', 5000, 'pix', v_com, private.brizu_dia_da_loja(v_loja, now()));
  -- uma mensalidade do clube de 80 no débito; outra, registrada há três dias; e uma de outro estabelecimento
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, payment_method, clube_periodo_id, entry_date, created_at)
  VALUES (v_loja, 'income', 8000, 'debit', gen_random_uuid(), private.brizu_dia_da_loja(v_loja, now()), now()),
         (v_loja, 'income', 8100, 'debit', gen_random_uuid(), private.brizu_dia_da_loja(v_loja, now() - interval '3 days'), now() - interval '3 days'),
         (v_b, 'income', 9900, 'debit', gen_random_uuid(), private.brizu_dia_da_loja(v_b, now()), now());
  -- o que a tela diz que fica de fora: lançamento à mão e atendimento concluído sem comanda
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, payment_method, entry_date, appointment_id)
  VALUES (v_loja, 'income', 111, 'pix', private.brizu_dia_da_loja(v_loja, now()), NULL),
         (v_loja, 'income', 222, 'pix', private.brizu_dia_da_loja(v_loja, now()), gen_random_uuid());
  -- 10 devolvidos da comanda
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, payment_method, entry_date, devolve_receita_id)
  SELECT v_loja, 'expense', 1000, 'pix', private.brizu_dia_da_loja(v_loja, now()), f.id FROM public.finance_entries f WHERE f.comanda_id = v_com;
  SET LOCAL session_replication_role = origin;
END $monta$;

SELECT pg_temp.igual('antes do pacote, as linhas', pg_temp.linhas(pg_temp.quadro('dona')), 'debit 1 8000, pix 1 5000');
SELECT pg_temp.igual('antes do pacote, as contas', pg_temp.contas(pg_temp.quadro('dona')), '1 0 0 1 8000 1000');
-- pacote de 300: 200 no Pix e 100 no crédito, pela rotina da tela
SELECT pg_temp.igual('vende o pacote', pg_temp.tenta('dona', format('SELECT ok FROM public.brizu_vender_pacote(%L, %L, %L, NULL, %L, 30000, %L)',
  pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('pacote'), gen_random_uuid(), '{"pix": 20000, "credit": 10000}'::jsonb)), 'true');
SELECT pg_temp.igual('as linhas', pg_temp.linhas(pg_temp.quadro('dona')), 'credit 1 10000, debit 1 8000, pix 2 25000');
SELECT pg_temp.igual('um pacote só, e a comanda não mudou', pg_temp.contas(pg_temp.quadro('dona')), '1 1 30000 1 8000 1000');
SELECT pg_temp.igual('a sócia lê igual', pg_temp.quadro('socia'), pg_temp.quadro('dona'));
SELECT pg_temp.igual('o total é o do livro', (SELECT sum((l ->> 'liquido_cents')::bigint)::text FROM jsonb_array_elements(pg_temp.quadro('dona')::jsonb -> 'linhas') l),
  (SELECT sum(f.amount_cents)::text FROM public.finance_entries f WHERE f.shop_id = pg_temp.id('loja') AND f.kind = 'income' AND f.created_at > now() - interval '1 hour'
      AND num_nonnulls(f.comanda_id, f.client_package_id, f.clube_periodo_id) = 1));
SELECT pg_temp.igual('o devolvido é o do mês', pg_temp.quadro('dona')::jsonb ->> 'devolvido_cents',
  pg_temp.tenta('dona', format('SELECT public.brizu_financeiro_do_mes(%L) ->> ''devolucoes_centavos''', pg_temp.id('loja'))));
SELECT pg_temp.igual('quatro dias: a mensalidade antiga entra', pg_temp.contas(pg_temp.quadro('dona', '4 days')), '1 1 30000 2 16100 1000');
SELECT pg_temp.igual('só a antiga: nada de hoje', pg_temp.linhas(pg_temp.quadro('dona', '4 days', '2 days')), 'debit 1 8100');
SELECT pg_temp.igual('período vazio', pg_temp.contas(pg_temp.quadro('dona', '20 days', '10 days')) || coalesce(pg_temp.linhas(pg_temp.quadro('dona', '20 days', '10 days')), ' sem linhas'),
  '0 0 0 0 0 0 sem linhas');
SELECT pg_temp.igual(q || ' não lê', pg_temp.quadro(q), '42501') FROM unnest(ARRAY['admin', 'gerente', 'recepcao', 'profissional', 'estranho', 'dona_b']) AS q;

ROLLBACK;
