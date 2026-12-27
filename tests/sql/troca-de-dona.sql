-- PLANO-BRIZU R63 (migração 20261124003158): na troca de dona, a anterior sai da equipe e a nova entra.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de uma sessão
-- authenticator: com session_user = postgres, as funções de papel liberam tudo).
--
-- Semente: a loja 1 tem a dona Ana (que também atende, com atendimento e comissão), a sócia e a
-- gerente; a loja 2 também é da Ana; na loja 3 a Ana é a dona principal e, na equipe, gerente.
-- A troca é feita como a do servidor (service_role: só grava owner_id) e como a do convite de posse
-- (redeem_shop_claim_invite).
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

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
-- a equipe da loja, sem depender da ordem de criação
CREATE FUNCTION pg_temp.equipe(_loja text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT string_agg(i.nome || ':' || m.role, ' ' ORDER BY i.nome)
    FROM public.shop_members m JOIN ids i ON i.id = m.user_id WHERE m.shop_id = pg_temp.id(_loja)
$f$;
-- a troca como o servidor faz (trocarDonaDaLoja)
CREATE OR REPLACE FUNCTION pg_temp.trocar(_loja text, _nova text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  UPDATE public.shops SET owner_id = pg_temp.id(_nova) WHERE id = pg_temp.id(_loja);
  RESET ROLE;
END $f$;
-- o que a pessoa consegue na loja: cada letra é uma porta de dinheiro que abriu
CREATE FUNCTION pg_temp.abre(_quem text, _loja text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_loja uuid := pg_temp.id(_loja); v_abriu text := ''; v_n bigint; p record;
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(_quem))::text, true);
  SET LOCAL ROLE authenticated;
  FOR p IN SELECT * FROM (VALUES
      ('regua', format('SELECT 1 WHERE public.brizu_dona_da_loja(%L, auth.uid())', v_loja)),
      ('comissoes', format('SELECT 1 FROM public.commissions WHERE shop_id = %L', v_loja)),
      ('livro', format('SELECT 1 FROM public.finance_entries WHERE shop_id = %L', v_loja)),
      ('resumo', format('SELECT public.brizu_comissoes_resumo(%L)', v_loja)),
      ('lista', format('SELECT public.brizu_comissoes_lista(%L, %L, ''pending'', NULL, NULL, 50)', v_loja, pg_temp.id('ficha_' || _loja))),
      ('pagar_todas', format('SELECT public.brizu_comissoes_pagar_todas(%L, %L, now(), 0, 0)', v_loja, gen_random_uuid())),
      ('pagar', format('SELECT public.dz23_pay_commissions(ARRAY[%L]::uuid[])', pg_temp.id('comissao_' || _loja))),
      ('lancar', format('INSERT INTO public.finance_entries (shop_id, kind, amount_cents, created_by) VALUES (%L, ''income'', 1, auth.uid()) RETURNING 1', v_loja)),
      ('pagamentos', format('SELECT public.brizu_financeiro_pagamentos(%L, now() - interval ''1 day'', now())', v_loja)),
      ('kpis', format('SELECT 1 FROM public.brizu_financeiro_recebimentos_kpis(%L, now() - interval ''1 day'', now() - interval ''7 days'', now() - interval ''30 days'', now())', v_loja)),
      ('recebimentos', format('SELECT count(*) FROM public.brizu_financeiro_recebimentos_lista(%L, now() - interval ''1 day'', NULL, NULL, 10)', v_loja)),
      ('sofia', format('SELECT 1 FROM public.brizu_sofia_receita_atendimentos(%L, now() - interval ''30 days'')', v_loja))
    ) AS v(porta, pedido) LOOP
    BEGIN
      EXECUTE p.pedido;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n > 0 THEN v_abriu := v_abriu || p.porta || ' '; END IF;
      -- desfaz o que a porta gravou, sem perder o que já foi anotado
      RAISE EXCEPTION USING ERRCODE = 'ZM001';
    EXCEPTION
      WHEN insufficient_privilege OR SQLSTATE 'ZM001' THEN NULL;
      -- o pedido de valor zero é inválido, mas só depois da autorização: a porta abriu
      WHEN invalid_parameter_value THEN
        IF p.porta <> 'pagar_todas' THEN RAISE; END IF;
        v_abriu := v_abriu || p.porta || ' ';
    END;
  END LOOP;
  RESET ROLE;
  RETURN rtrim(v_abriu);
END $f$;

DO $$
DECLARE
  v_n text; v_loja uuid; v_loja2 uuid; v_loja3 uuid; v_srv uuid; v_cli uuid; v_ficha uuid; v_ap uuid; v_com uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH v_n IN ARRAY ARRAY['ana', 'socia', 'gerente', 'nova'] LOOP
    INSERT INTO ids VALUES (v_n, gen_random_uuid());
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (pg_temp.id(v_n), 'prova-troca-' || pg_temp.id(v_n) || '@teste.invalid', now());
  END LOOP;
  FOREACH v_n IN ARRAY ARRAY['loja', 'loja2', 'loja3'] LOOP
    INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
    VALUES (ARRAY['barbearia'], pg_temp.id('ana'), 'Prova Troca', 'prova-troca-' || gen_random_uuid(), now() + interval '10 days', 'America/Sao_Paulo')
    RETURNING id INTO v_loja;
    INSERT INTO ids VALUES (v_n, v_loja);
  END LOOP;
  v_loja := pg_temp.id('loja'); v_loja2 := pg_temp.id('loja2'); v_loja3 := pg_temp.id('loja3');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('ana'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'), (v_loja, pg_temp.id('gerente'), 'manager'),
    (v_loja, pg_temp.id('nova'), 'manager'),
    (v_loja2, pg_temp.id('ana'), 'owner'), (v_loja3, pg_temp.id('ana'), 'manager');
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('ana'), 'owner') ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Ana Prova', pg_temp.id('ana')) RETURNING id INTO v_ficha;
  INSERT INTO public.services (shop_id, name) VALUES (v_loja, 'Corte Prova') RETURNING id INTO v_srv;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Prova', '+5511900000001') RETURNING id INTO v_cli;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_ficha, v_srv, v_cli, now() - interval '3 hours', now() - interval '2 hours', 'completed', 100) RETURNING id INTO v_ap;
  INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
  VALUES (v_loja, v_ficha, v_ap, 40, 'pending') RETURNING id INTO v_com;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date)
  VALUES (v_loja, 'income', 10000, current_date), (v_loja2, 'income', 20000, current_date), (v_loja3, 'income', 30000, current_date);
  INSERT INTO ids VALUES ('ficha_loja', v_ficha), ('atendimento', v_ap), ('comissao_loja', v_com);
  FOREACH v_n IN ARRAY ARRAY['loja2', 'loja3'] LOOP
    INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id(v_n), 'Outra Prova') RETURNING id INTO v_ficha;
    INSERT INTO public.commissions (shop_id, professional_id, amount, status)
    VALUES (pg_temp.id(v_n), v_ficha, 50, 'pending') RETURNING id INTO v_com;
    INSERT INTO ids VALUES ('ficha_' || v_n, v_ficha), ('comissao_' || v_n, v_com);
  END LOOP;
  SET LOCAL session_replication_role = origin;
END $$;

-- a prova por papel só vale numa sessão authenticator (a mesma da API)
SET SESSION AUTHORIZATION authenticator;
CREATE TEMP TABLE antes ON COMMIT DROP AS
  SELECT pg_temp.abre('ana', 'loja') AS ana, pg_temp.abre('socia', 'loja') AS socia, pg_temp.abre('ana', 'loja2') AS ana2;
SELECT pg_temp.igual('portas da dona antes', (SELECT ana LIKE 'regua comissoes livro resumo lista pagar_todas pagar lancar pagamentos kpis recebimentos sofia' FROM antes), true);

-- 1) a plataforma troca a dona
SELECT pg_temp.trocar('loja', 'nova');
SELECT pg_temp.igual('portas da antiga depois', pg_temp.abre('ana', 'loja'), '');
SELECT pg_temp.igual('portas da nova', pg_temp.abre('nova', 'loja'), (SELECT ana FROM antes));
SELECT pg_temp.igual('portas da sócia', pg_temp.abre('socia', 'loja'), (SELECT socia FROM antes));
SELECT pg_temp.igual('a antiga na outra loja dela', pg_temp.abre('ana', 'loja2'), (SELECT ana2 FROM antes));
RESET SESSION AUTHORIZATION;
SELECT pg_temp.igual('equipe da loja', pg_temp.equipe('loja'), 'gerente:manager nova:owner socia:owner');
SELECT pg_temp.igual('equipe da outra loja', pg_temp.equipe('loja2'), 'ana:owner');
-- a ficha perde o login; o histórico e a comissão continuam nela
SELECT pg_temp.igual('login da ficha', (SELECT p.user_id FROM public.professionals p WHERE p.id = pg_temp.id('ficha_loja')), NULL::uuid);
SELECT pg_temp.igual('atendimento da ficha', (SELECT a.professional_id FROM public.appointments a WHERE a.id = pg_temp.id('atendimento')), pg_temp.id('ficha_loja'));
SELECT pg_temp.igual('comissão da ficha', (SELECT c.professional_id::text || ' ' || c.amount::int || ' ' || c.status FROM public.commissions c WHERE c.id = pg_temp.id('comissao_loja')),
  pg_temp.id('ficha_loja')::text || ' 40 pending');

-- 2) gravar a mesma dona não tira ninguém
CREATE TEMP TABLE linha_da_dona ON COMMIT DROP AS
  SELECT m.id FROM public.shop_members m WHERE m.shop_id = pg_temp.id('loja') AND m.user_id = pg_temp.id('nova');
UPDATE public.shops SET owner_id = owner_id, name = 'Prova Troca 1' WHERE id = pg_temp.id('loja');
SELECT pg_temp.igual('a mesma linha da dona, sem apagar e recriar',
  (SELECT m.id FROM public.shop_members m WHERE m.shop_id = pg_temp.id('loja') AND m.user_id = pg_temp.id('nova')), (SELECT l.id FROM linha_da_dona l));
SELECT pg_temp.igual('equipe sem troca', pg_temp.equipe('loja'), 'gerente:manager nova:owner socia:owner');

-- e outra coluna não mexe na equipe; gravar a mesma dona recoloca quem está fora ("Recriar owner")
DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('nova');
UPDATE public.shops SET name = 'Prova Troca 2' WHERE id = pg_temp.id('loja');
SELECT pg_temp.igual('equipe com outra coluna gravada', pg_temp.equipe('loja'), 'gerente:manager socia:owner');
UPDATE public.shops SET owner_id = owner_id WHERE id = pg_temp.id('loja');
SELECT pg_temp.igual('dona recolocada', pg_temp.equipe('loja'), 'gerente:manager nova:owner socia:owner');

-- 3) a troca de volta: a primeira volta a ser a dona e a segunda sai
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.trocar('loja', 'ana');
SELECT pg_temp.igual('portas da dona de volta', pg_temp.abre('ana', 'loja'), (SELECT ana FROM antes));
SELECT pg_temp.igual('portas de quem saiu', pg_temp.abre('nova', 'loja'), '');
-- e passar para a sócia: ela vira a dona principal, sem perder a linha dela
SELECT pg_temp.trocar('loja', 'socia');
SELECT pg_temp.igual('portas da sócia que virou dona', pg_temp.abre('socia', 'loja'), (SELECT ana FROM antes));
RESET SESSION AUTHORIZATION;
SELECT pg_temp.igual('equipe com a sócia de dona', pg_temp.equipe('loja'), 'gerente:manager socia:owner');

-- 4) só a linha de papel owner sai: um papel que a antiga já tinha na equipe continua, sem o dinheiro
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.trocar('loja3', 'nova');
SELECT pg_temp.igual('portas da antiga que é gerente', pg_temp.abre('ana', 'loja3'), '');
RESET SESSION AUTHORIZATION;
SELECT pg_temp.igual('equipe da loja 3', pg_temp.equipe('loja3'), 'ana:manager nova:owner');

-- 5) o convite de posse também tira a antiga; quem o resgata já sendo da equipe passa a owner
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja2'), pg_temp.id('nova'), 'reception');
-- (só loja a reivindicar aceita o convite: 20261124003321)
UPDATE public.shops SET claim_status = 'invited' WHERE id = pg_temp.id('loja2');
INSERT INTO public.shop_claim_invites (shop_id, token_hash, status, expires_at)
VALUES (pg_temp.id('loja2'), 'prova-troca-' || pg_temp.id('loja2'), 'active', now() + interval '1 day');
SELECT pg_temp.igual('convite de posse', (SELECT r.ok FROM public.redeem_shop_claim_invite('prova-troca-' || pg_temp.id('loja2'), pg_temp.id('nova'), ARRAY['tattoo']) r), true);
SELECT pg_temp.igual('equipe depois do convite', pg_temp.equipe('loja2'), 'nova:owner');

-- 6) pelo navegador ninguém troca a dona, nem ela mesma: é recusado, ou não alcança linha nenhuma
SET SESSION AUTHORIZATION authenticator;
DO $$
DECLARE v_quem text; v_n bigint;
BEGIN
  FOREACH v_quem IN ARRAY ARRAY['socia', 'gerente', 'ana', 'nova'] LOOP
    PERFORM set_config('request.jwt.claims',
      jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(v_quem))::text, true);
    SET LOCAL ROLE authenticated;
    BEGIN
      UPDATE public.shops SET owner_id = pg_temp.id('gerente') WHERE id IN (pg_temp.id('loja'), pg_temp.id('loja2'));
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n > 0 THEN RAISE EXCEPTION 'FALHOU: % trocou a dona pelo navegador', v_quem; END IF;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RESET ROLE;
  END LOOP;
END $$;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.igual('donas depois das tentativas', (SELECT string_agg(i.nome, ' ' ORDER BY i.nome)
  FROM public.shops s JOIN ids i ON i.id = s.owner_id WHERE s.id IN (pg_temp.id('loja'), pg_temp.id('loja2'))), 'nova socia');

-- não há "dona anterior nula" para tratar: a coluna não aceita nulo
SELECT pg_temp.igual('owner_id obrigatório', (SELECT a.attnotnull FROM pg_attribute a
  WHERE a.attrelid = 'public.shops'::regclass AND a.attname = 'owner_id'), true);

-- 7) ninguém chama a função do gatilho por fora
SELECT pg_temp.igual('EXECUTE na função do gatilho',
  has_function_privilege('authenticated', 'private.brizu_troca_de_dona_na_equipe()', 'EXECUTE')
  OR has_function_privilege('anon', 'private.brizu_troca_de_dona_na_equipe()', 'EXECUTE'), false);

DO $$ BEGIN RAISE NOTICE 'troca-de-dona: OK'; END $$;
DROP FUNCTION pg_temp.trocar(text, text);
ROLLBACK;
