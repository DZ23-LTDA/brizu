-- O caminho da dona até assinar (20261124003775). Como a API vê: session_user = authenticator. Prova:
--   1  papéis: nenhuma sessão (dona, sócia, gerente, recepção, profissional, cliente, estranha, super admin) nem anônimo conta ou
--      lê direto; o suporte entra com a sessão da dona, então cai na mesma recusa; o servidor só lê em nome do super admin;
--   2  passo fora da lista é recusado, e origem fora da lista não é guardada;
--   3  a origem é só a do mês passado, com 30 passagens no passo e 10 na origem, de dez em dez; fora do período nada conta;
--   4  empresas: só a primeira de cada dona, criada por ela; cada passo sai do que o banco guarda; concessão não é assinatura;
--   5  só os três períodos;
--   6  a limpeza apaga o que passou de 13 meses nas duas contagens, e nada antes disso.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('super'), ('dona'), ('socia'), ('gerente'), ('recepcao'), ('prof'), ('cliente'), ('estranha'),
  ('dona_pix'), ('dona_cartao'), ('dona_teste'), ('dona_incompleta'), ('dona_concessao'), ('dona_plataforma'), ('dona_catalogo'),
  ('dona_assumiu'), ('dona_antiga'),
  ('so_criou'), ('segunda'), ('pix'), ('cartao'), ('teste'), ('incompleta'), ('concessao'), ('plataforma'), ('catalogo'), ('assumiu'), ('antiga');
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql AS $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.hoje() RETURNS date LANGUAGE sql AS $f$ SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN RAISE EXCEPTION '%: esperava %, veio %', _o_que, _esperado, _veio; END IF;
END $f$;
CREATE FUNCTION pg_temp.como(_quem text, _sql text, _papel text DEFAULT 'service_role') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', (jsonb_build_object('role', _papel, 'aal', 'aal2')
    || CASE WHEN _quem IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('sub', pg_temp.id(_quem)) END)::text, true);
  SET SESSION AUTHORIZATION authenticator;
  PERFORM set_config('role', _papel, true);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := SQLSTATE || ' ' || SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.le(_dias integer) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(NULL, format('SELECT public.brizu_plataforma_caminho_ate_assinar(%L, %s)', pg_temp.id('super'), _dias))::jsonb $f$;

-- o banco de teste pode já ter empresas: a prova mede a diferença
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at)
SELECT i.id, 'prova-3775-' || i.nome || '@teste.invalid', now() FROM ids i
 WHERE i.nome IN ('super', 'dona', 'socia', 'gerente', 'recepcao', 'prof', 'cliente', 'estranha') OR i.nome LIKE 'dona\_%';
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('super'), 'super_admin');
SET LOCAL session_replication_role = origin;
DELETE FROM private.brizu_passos_do_site;
CREATE TEMP TABLE antes ON COMMIT DROP AS SELECT d AS dias, pg_temp.le(d) -> 'empresas' AS empresas FROM unnest(ARRAY[30, 90, 365]) d;

SET LOCAL session_replication_role = replica;
INSERT INTO public.shops (id, ramos, owner_id, name, slug, plan, plan_status, timezone, created_at)
SELECT pg_temp.id(l.loja), ARRAY['barbearia'], pg_temp.id(l.dona), 'Prova ' || l.loja,
       'prova-3775-' || replace(l.loja, '_', '-') || '-' || left(pg_temp.id(l.loja)::text, 8), 'free', 'active', 'America/Sao_Paulo', now() - l.idade
  FROM (VALUES ('so_criou', 'dona', interval '10 days'), ('segunda', 'dona', interval '1 day'), ('pix', 'dona_pix', interval '40 days'),
               ('cartao', 'dona_cartao', interval '5 days'), ('teste', 'dona_teste', interval '5 days'), ('incompleta', 'dona_incompleta', interval '5 days'),
               ('concessao', 'dona_concessao', interval '5 days'), ('plataforma', 'dona_plataforma', interval '5 days'),
               ('catalogo', 'dona_catalogo', interval '5 days'), ('assumiu', 'dona_assumiu', interval '5 days'),
               ('antiga', 'dona_antiga', interval '400 days')) AS l(loja, dona, idade);
UPDATE public.shops SET plan = 'pro', plan_origem = 'manual' WHERE id = pg_temp.id('concessao');
UPDATE public.shops SET source = 'csv_import' WHERE id = pg_temp.id('catalogo');
UPDATE public.shops SET claimed_at = now() WHERE id = pg_temp.id('assumiu');
INSERT INTO public.platform_shop_creations (chave, dados, dados_hash, owner_email, shop_id)
VALUES (gen_random_uuid(), '{}', 'prova-3775', 'prova-3775@teste.invalid', pg_temp.id('plataforma'));
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.id('so_criou'), pg_temp.id(m.quem), m.papel::public.member_role
  FROM (VALUES ('dona', 'owner'), ('socia', 'owner'), ('gerente', 'manager'), ('recepcao', 'reception')) AS m(quem, papel);
INSERT INTO public.professionals (shop_id, user_id, name) VALUES (pg_temp.id('so_criou'), pg_temp.id('prof'), 'Profissional 3775');
INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (pg_temp.id('so_criou'), 'Cliente 3775', '11900003775', pg_temp.id('cliente'));
-- a empresa do Pix fez tudo; a do cartão assinou sem marcar nada; o que é da segunda empresa não conta
INSERT INTO public.services (shop_id, name, price, duration_minutes)
SELECT pg_temp.id(l), 'Serviço 3775', 50, 30 FROM unnest(ARRAY['pix', 'cartao', 'segunda']) l;
INSERT INTO public.professionals (shop_id, name) VALUES (pg_temp.id('pix'), 'Profissional 3775');
INSERT INTO public.appointments (shop_id, service_id, professional_id, starts_at, ends_at, status)
SELECT s.shop_id, s.id, p.id, now() + interval '1 day', now() + interval '1 day 30 minutes', 'canceled'
  FROM public.services s JOIN public.professionals p USING (shop_id) WHERE s.shop_id = pg_temp.id('pix');
INSERT INTO public.pix_charges (shop_id, plan_code, amount_cents, correlation_id, status, paid_at) VALUES
  (pg_temp.id('pix'), 'pro', 100, 'prova-3775-pago', 'refunded', now()),
  (pg_temp.id('so_criou'), 'pro', 100, 'prova-3775-aberto', 'pending', NULL);
INSERT INTO public.stripe_subscriptions (user_id, shop_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status, environment)
SELECT pg_temp.id('dona_' || a.loja), pg_temp.id(a.loja), 'sub_prova3775_' || a.loja, 'cus_prova3775', 'prod_prova', 'price_prova', a.situacao, a.ambiente
  FROM (VALUES ('cartao', 'canceled', 'live'), ('teste', 'active', 'sandbox'), ('incompleta', 'incomplete_expired', 'live')) AS a(loja, situacao, ambiente);
SET LOCAL session_replication_role = origin;

-- 1) papéis
DO $$
DECLARE
  v_quem text; v_papel text; v_porta text;
  v_portas text[] := ARRAY['SELECT public.brizu_contar_passo_do_site(''planos'', ''google'')',
                           format('SELECT public.brizu_plataforma_caminho_ate_assinar(%L, 30)', pg_temp.id('super')),
                           'SELECT private.brizu_apagar_contagens_antigas()', 'SELECT count(*) FROM private.brizu_passos_do_site'];
BEGIN
  FOREACH v_porta IN ARRAY v_portas LOOP
    FOREACH v_quem IN ARRAY ARRAY['super', 'dona', 'socia', 'gerente', 'recepcao', 'prof', 'cliente', 'estranha', NULL] LOOP
      PERFORM pg_temp.igual('1) ' || coalesce(v_quem, 'sem sessão') || ': ' || v_porta, left(pg_temp.como(v_quem, v_porta, 'authenticated'), 23), '42501 permission denied');
    END LOOP;
    PERFORM pg_temp.igual('1) anônimo: ' || v_porta, left(pg_temp.como(NULL, v_porta, 'anon'), 23), '42501 permission denied');
  END LOOP;
  -- o servidor também não mexe na tabela nem chama a limpeza
  PERFORM pg_temp.igual('1) servidor na limpeza', left(pg_temp.como(NULL, v_portas[3]), 23), '42501 permission denied');
  PERFORM pg_temp.igual('1) servidor na tabela', left(pg_temp.como(NULL, v_portas[4]), 23), '42501 permission denied');
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.igual('1) ' || v_papel || ' na tabela', has_table_privilege(v_papel, 'private.brizu_passos_do_site', 'SELECT, INSERT, UPDATE, DELETE')::text, 'false');
  END LOOP;
  FOREACH v_quem IN ARRAY ARRAY['dona', 'socia', 'gerente', 'recepcao', 'prof', 'cliente', 'estranha'] LOOP
    PERFORM pg_temp.igual('1) servidor em nome de ' || v_quem,
      pg_temp.como(NULL, format('SELECT public.brizu_plataforma_caminho_ate_assinar(%L, 30)', pg_temp.id(v_quem))), '42501 so_super_admin');
  END LOOP;
  PERFORM pg_temp.igual('1) servidor sem dizer quem', pg_temp.como(NULL, 'SELECT public.brizu_plataforma_caminho_ate_assinar(NULL, 30)'), '42501 so_super_admin');
END $$;

-- 2) o que entra
DO $$
BEGIN
  PERFORM pg_temp.igual('2) vazio', (pg_temp.le(30) -> 'site')::text, '{}');
  PERFORM pg_temp.igual('2) passo inventado', left(pg_temp.como(NULL, 'SELECT public.brizu_contar_passo_do_site(''senha'', ''google'')'), 5), '23514');
  PERFORM pg_temp.igual('2) sem passo', left(pg_temp.como(NULL, 'SELECT public.brizu_contar_passo_do_site(NULL, ''google'')'), 5), '23502');
  PERFORM pg_temp.como(NULL, 'SELECT public.brizu_contar_passo_do_site(''planos'', ''google'')');
  PERFORM pg_temp.como(NULL, 'SELECT public.brizu_contar_passo_do_site(''planos'', ''google'')');
  PERFORM pg_temp.como(NULL, 'SELECT public.brizu_contar_passo_do_site(''planos'', ''maria@exemplo.com'')');
  PERFORM pg_temp.como(NULL, 'SELECT public.brizu_contar_passo_do_site(''planos'', NULL)');
  PERFORM pg_temp.igual('2) o que ficou guardado',
    (SELECT string_agg(format('%s %s %s %s', p.dia = pg_temp.hoje(), p.passo, p.origem, p.total), ', ' ORDER BY p.origem) FROM private.brizu_passos_do_site p),
    't planos google 2, t planos sem_origem 2');
END $$;

-- 3) a origem é a do mês passado, igual em todo período; com pouca gente não aparece
DO $$
DECLARE
  v_mes date := date_trunc('month', pg_temp.hoje())::date;
  v_dias integer;
BEGIN
  DELETE FROM private.brizu_passos_do_site;
  -- google tem 19 no mês passado; a véspera dele e hoje, que levariam a 20 ou mais, ficam de fora
  INSERT INTO private.brizu_passos_do_site (dia, passo, origem, total) VALUES
    ((v_mes - interval '1 month')::date, 'planos', 'google', 6), (v_mes - 1, 'planos', 'google', 13), (v_mes - 1, 'planos', 'tiktok', 9),
    (v_mes - 1, 'planos', 'sem_origem', 11), (v_mes - 1, 'cadastro', 'instagram', 29),
    ((v_mes - interval '1 month')::date, 'negocios', 'youtube', 40), ((v_mes - interval '1 month')::date - 1, 'planos', 'google', 100), (pg_temp.hoje(), 'planos', 'google', 100), (pg_temp.hoje(), 'cadastro', 'sem_origem', 1);
  FOREACH v_dias IN ARRAY ARRAY[30, 90, 365] LOOP
    PERFORM pg_temp.igual('3) origem em ' || v_dias || ' dias', (pg_temp.le(v_dias) #> '{site,planos,origens}')::text, '{"google": 10}');
    PERFORM pg_temp.igual('3) visita só no mês passado, em ' || v_dias || ' dias', (pg_temp.le(v_dias) #> '{site,negocios,origens}')::text, '{"youtube": 40}');
    PERFORM pg_temp.igual('3) 29 no passo, em ' || v_dias || ' dias', (pg_temp.le(v_dias) #> '{site,cadastro,origens}')::text, '{}');
  END LOOP;

  DELETE FROM private.brizu_passos_do_site;
  INSERT INTO private.brizu_passos_do_site (dia, passo, origem, total)
    SELECT pg_temp.hoje() - d.atras, 'negocios', 'sem_origem', d.total
      FROM (VALUES (29, 5), (30, 500), (89, 7), (90, 11), (364, 50), (365, 1)) AS d(atras, total);
  PERFORM pg_temp.igual('3) totais',
    concat_ws(' ', pg_temp.le(30) #>> '{site,negocios,total}', pg_temp.le(90) #>> '{site,negocios,total}', pg_temp.le(365) #>> '{site,negocios,total}'), '5 512 573');
END $$;

-- 4) empresas
DO $$
DECLARE
  r record;
BEGIN
  -- 30 dias: so_criou, cartao, teste, incompleta, concessao; 90 dias soma a do Pix; a de 400 dias não entra em nenhum
  FOR r IN SELECT a.dias, a.empresas, pg_temp.le(a.dias) -> 'empresas' AS depois, e.criadas, e.servico, e.agendamento, e.assinaram
             FROM antes a JOIN (VALUES (30, 5, 1, 0, 1), (90, 6, 2, 1, 2), (365, 6, 2, 1, 2)) AS e(dias, criadas, servico, agendamento, assinaram) USING (dias) LOOP
    PERFORM pg_temp.igual('4) ' || r.dias || ' dias',
      format('%s %s %s %s', (r.depois ->> 'criadas')::int - (r.empresas ->> 'criadas')::int, (r.depois ->> 'com_servico')::int - (r.empresas ->> 'com_servico')::int,
             (r.depois ->> 'com_agendamento')::int - (r.empresas ->> 'com_agendamento')::int, (r.depois ->> 'assinaram')::int - (r.empresas ->> 'assinaram')::int),
      format('%s %s %s %s', r.criadas, r.servico, r.agendamento, r.assinaram));
  END LOOP;
  PERFORM pg_temp.igual('4) só números', (SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(pg_temp.le(30) -> 'empresas') k),
    'assinaram,com_agendamento,com_servico,criadas');
END $$;

-- 5) períodos
DO $$
DECLARE v text;
BEGIN
  FOREACH v IN ARRAY ARRAY['NULL', '0', '29', '31', '100000'] LOOP
    PERFORM pg_temp.igual('5) período ' || v,
      pg_temp.como(NULL, format('SELECT public.brizu_plataforma_caminho_ate_assinar(%L, %s)', pg_temp.id('super'), v)), '22023 periodo_invalido');
  END LOOP;
END $$;

-- 6) prazo de 13 meses nas duas contagens
DO $$
DECLARE
  v_limite date := (pg_temp.hoje() - interval '13 months')::date;
BEGIN
  DELETE FROM private.brizu_passos_do_site;
  INSERT INTO private.brizu_passos_do_site (dia, passo, origem, total)
  SELECT d, 'planos', 'google', 1 FROM unnest(ARRAY[v_limite - 1, v_limite, pg_temp.hoje()]) d;
  INSERT INTO private.brizu_passos_do_agendamento (shop_id, dia, passo, total)
  SELECT pg_temp.id('pix'), d, 'booking_started', 1 FROM unnest(ARRAY[v_limite - 1, v_limite, pg_temp.hoje()]) d;
  PERFORM private.brizu_apagar_contagens_antigas();
  PERFORM pg_temp.igual('6) site', (SELECT string_agg(dia::text, ',' ORDER BY dia) FROM private.brizu_passos_do_site), v_limite || ',' || pg_temp.hoje());
  PERFORM pg_temp.igual('6) agendamento', (SELECT string_agg(dia::text, ',' ORDER BY dia) FROM private.brizu_passos_do_agendamento WHERE shop_id = pg_temp.id('pix')),
    v_limite || ',' || pg_temp.hoje());
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM pg_temp.igual('6) rotina agendada', (SELECT j.schedule || ' ' || j.command FROM cron.job j WHERE j.jobname = 'brizu-retencao-contagens' AND j.active),
      '57 4 * * * SELECT private.brizu_apagar_contagens_antigas()');
  END IF;
END $$;

SELECT 'ok: caminho até assinar' AS resultado;
ROLLBACK;
