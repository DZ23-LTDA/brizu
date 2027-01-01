-- Item 1.312 (20261124003584): a cobrança do plano só abre para a dona e a sócia, e os códigos dela não saem pela API.
--   1. ATAQUE: quem é da equipe e não é dona não vê cobrança nenhuma; ninguém lê, filtra nem converte em JSON os códigos;
--   2. a leitura de /admin/assinaturas segue abrindo para dona e sócia, e o suporte segue com plano, valor e situação;
--   3. a assinatura no cartão segue abrindo só para quem contratou (e o suporte na conta dela), sem os códigos;
--   4. o servidor lê tudo; coluna nova nas duas tabelas é cobrada;
--   5. contraprova: com a regra de antes, a recepção lê o código do Pix.
-- Pela API de verdade: sessão authenticator com o papel e o JWT de cada pessoa (por isso roda como supabase_admin).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_o text, _veio text, _quer text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _quer THEN RAISE EXCEPTION 'FALHOU: %: esperado "%", veio "%"', _o, _quer, _veio; END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('profissional'), ('cliente'), ('estranho'),
  ('dona_de_outro'), ('equipe'), ('equipe_s'), ('suporte_s'), ('loja'), ('outra_loja');
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE plpgsql STABLE AS $f$
DECLARE v uuid;
BEGIN
  SELECT id INTO STRICT v FROM ids WHERE nome = _n;
  RETURN v;
END $f$;
-- cada chamada é um pedido novo: sem a marca que o gancho do suporte deixa no pedido
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE
      WHEN _quem IN ('anon', 'service_role') THEN json_build_object('role', _quem)
      WHEN _quem = 'suporte' THEN json_build_object('role', 'authenticated', 'sub', pg_temp.id('dona'), 'session_id', pg_temp.id('suporte_s'))
      ELSE json_build_object('role', 'authenticated', 'sub', pg_temp.id(_quem)) END::text, true),
    set_config('brizu.sem_suporte', '', true);
  EXECUTE format('SET LOCAL ROLE %I', CASE WHEN _quem IN ('anon', 'service_role') THEN _quem ELSE 'authenticated' END);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN insufficient_privilege THEN v := 'SEM PERMISSÃO';
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN coalesce(v, 'NADA');
END $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at, created_at)
SELECT id, 'plano-' || id || '@teste.invalid', now(), now() FROM ids
 WHERE nome NOT IN ('loja', 'outra_loja', 'equipe_s', 'suporte_s');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (pg_temp.id('equipe_s'), pg_temp.id('equipe'), now(), now(), 'aal2');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('equipe'), 'super_admin');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, trial_ends_at)
SELECT ARRAY['barbearia'], pg_temp.id(l), pg_temp.id(d), 'Prova plano', 'prova-plano-' || pg_temp.id(l), now() + interval '10 days'
  FROM (VALUES ('loja', 'dona'), ('outra_loja', 'dona_de_outro')) AS x(l, d);
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.id(l), pg_temp.id(p), r::public.member_role
  FROM (VALUES ('loja', 'dona', 'owner'), ('loja', 'socia', 'owner'), ('loja', 'admin', 'admin'), ('loja', 'gerente', 'manager'),
               ('loja', 'recepcao', 'reception'), ('loja', 'profissional', 'professional'),
               ('outra_loja', 'dona_de_outro', 'owner')) AS x(l, p, r);
INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (pg_temp.id('loja'), 'Cliente', '+5511900003584', pg_temp.id('cliente'));
INSERT INTO public.pix_charges (shop_id, plan_code, amount_cents, status, correlation_id, gateway_charge_id, br_code, qr_code_image)
VALUES (pg_temp.id('loja'), 'pro_monthly', 9900, 'pending', 'SEGREDO-c', 'SEGREDO-g', 'SEGREDO-b', 'SEGREDO-q');
INSERT INTO public.stripe_subscriptions (user_id, shop_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status, environment)
VALUES (pg_temp.id('dona'), pg_temp.id('loja'), 'SEGREDO-s', 'SEGREDO-u', 'p', 'p', 'active', 'sandbox');
SET LOCAL session_replication_role = origin;

-- o suporte entra na conta da dona, no estabelecimento dela
ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.brizu_barrar_sessao_revogada';
CREATE TEMP TABLE aberta ON COMMIT DROP AS
  SELECT (public.brizu_suporte_preparar(pg_temp.id('equipe'), pg_temp.id('equipe_s'), pg_temp.id('dona'), pg_temp.id('loja'),
                                        'prova') ->> 'id')::uuid AS id;
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (pg_temp.id('suporte_s'), pg_temp.id('dona'), now(), now(), 'aal1');
SELECT public.brizu_suporte_ligar(id, pg_temp.id('suporte_s')) IS NOT NULL AS ligado FROM aberta;

CREATE TEMP TABLE fechadas (tabela text, coluna text) ON COMMIT DROP;
INSERT INTO fechadas VALUES ('pix_charges', 'correlation_id'), ('pix_charges', 'gateway_charge_id'), ('pix_charges', 'br_code'),
  ('pix_charges', 'qr_code_image'), ('stripe_subscriptions', 'stripe_customer_id'), ('stripe_subscriptions', 'stripe_subscription_id');
GRANT SELECT ON fechadas TO PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE
  q text;
  f record;
  ataque text;
  v_pessoas constant text[] := ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'dona_de_outro', 'suporte'];
  -- a leitura de src/routes/_authenticated/admin/assinaturas.tsx
  v_tela constant text := format('SELECT string_agg(x.plan_code || '' '' || x.amount_cents || '' '' || x.status, '','')
    FROM (SELECT id, plan_code, amount_cents, status, created_at FROM public.pix_charges WHERE shop_id = %L ORDER BY created_at DESC LIMIT 5) x', pg_temp.id('loja'));
BEGIN
  PERFORM pg_temp.confere('a sessão é mesmo de suporte', pg_temp.como('suporte', 'SELECT public.brizu_estado_da_sessao()'), 'suporte');
  FOREACH q IN ARRAY v_pessoas LOOP
    -- 1 e 2) a cobrança do plano
    PERFORM pg_temp.confere(q || ' na tela da assinatura', pg_temp.como(q, v_tela),
      CASE WHEN q IN ('dona', 'socia', 'suporte') THEN 'pro_monthly 9900 pending' ELSE 'NADA' END);
    PERFORM pg_temp.confere(q || ' conta cobranças', pg_temp.como(q, 'SELECT count(*) FROM public.pix_charges'),
      CASE WHEN q IN ('dona', 'socia', 'suporte') THEN '1' ELSE '0' END);
    -- 3) a assinatura no cartão
    PERFORM pg_temp.confere(q || ' e a assinatura no cartão', pg_temp.como(q, 'SELECT status FROM public.stripe_subscriptions'),
      CASE WHEN q IN ('dona', 'suporte') THEN 'active' ELSE 'NADA' END);
  END LOOP;
  PERFORM pg_temp.confere('sem entrar', pg_temp.como('anon', 'SELECT count(id) FROM public.pix_charges')
    || ' ' || pg_temp.como('anon', 'SELECT count(id) FROM public.stripe_subscriptions'), 'SEM PERMISSÃO SEM PERMISSÃO');
  -- os códigos, por todos os caminhos
  FOR f IN SELECT * FROM fechadas LOOP
    FOREACH q IN ARRAY v_pessoas || ARRAY['anon'] LOOP
      FOREACH ataque IN ARRAY ARRAY['SELECT %1$I FROM public.%2$I', 'SELECT count(*) FROM public.%2$I WHERE %1$I LIKE ''SEGREDO%%''',
                                    'SELECT status FROM public.%2$I ORDER BY %1$I', 'SELECT to_jsonb(x) ->> %1$L FROM public.%2$I x'] LOOP
        PERFORM pg_temp.confere('ATAQUE: ' || q || ', ' || f.tabela || '.' || f.coluna, pg_temp.como(q, format(ataque, f.coluna, f.tabela)), 'SEM PERMISSÃO');
      END LOOP;
    END LOOP;
    PERFORM pg_temp.confere('o servidor lê ' || f.coluna,
      (pg_temp.como('service_role', format('SELECT %I FROM public.%I WHERE shop_id = %L', f.coluna, f.tabela, pg_temp.id('loja'))) LIKE 'SEGREDO%')::text, 'true');
  END LOOP;
END $$;
RESET SESSION AUTHORIZATION;

-- 4) coluna nova: alguém decide se a API lê. Lê: GRANT SELECT (coluna) na migração dela. Não lê: entra em "fechadas".
CREATE FUNCTION pg_temp.sem_decisao() RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(c.relname || '.' || a.attname, ', ' ORDER BY c.relname, a.attnum)
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   WHERE c.oid IN ('public.pix_charges'::regclass, 'public.stripe_subscriptions'::regclass)
     -- certo é a API ler a coluna que não está em "fechadas" e só ela; o que foge disso aparece aqui
     AND has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT')
         <> (NOT EXISTS (SELECT 1 FROM fechadas f WHERE f.tabela = c.relname AND f.coluna = a.attname))
$f$;
SELECT pg_temp.confere('coluna sem decisão de leitura pela API', pg_temp.sem_decisao(), NULL);
ALTER TABLE public.pix_charges ADD COLUMN prova_coluna_nova text;
SELECT pg_temp.confere('a prova enxerga a coluna nova', pg_temp.sem_decisao(), 'pix_charges.prova_coluna_nova');
-- saída indireta: rotina da API que cite um dos códigos das duas tabelas
SELECT pg_temp.confere('rotina que a API chama cita código da cobrança', (
  SELECT string_agg(p.oid::regprocedure::text, ', ') FROM pg_proc p
   WHERE p.pronamespace <> pg_my_temp_schema() AND p.prosrc ~ '(pix_charges|stripe_subscriptions)'
     AND p.prosrc ~ '(correlation_id|gateway_charge_id|br_code|qr_code_image|stripe_customer_id|stripe_subscription_id)'
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'))), NULL);
-- e visão que a API leia sobre uma das duas
SELECT pg_temp.confere('visão que a API lê sobre a cobrança', (
  SELECT string_agg(DISTINCT r.ev_class::regclass::text, ', ')
    FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
   WHERE d.refobjid IN ('public.pix_charges'::regclass, 'public.stripe_subscriptions'::regclass)
     AND (has_any_column_privilege('authenticated', r.ev_class, 'SELECT') OR has_any_column_privilege('anon', r.ev_class, 'SELECT'))), NULL);

-- 5) contraprova: a regra de antes entrega o código do Pix à recepção
DROP POLICY "pix_charges: dona e socia leem" ON public.pix_charges;
CREATE POLICY pix_charges_member_read ON public.pix_charges FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
GRANT SELECT ON public.pix_charges TO authenticated;
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere('a contraprova enxerga', pg_temp.como('recepcao', 'SELECT br_code FROM public.pix_charges'), 'SEGREDO-b');
RESET SESSION AUTHORIZATION;

SELECT 'a cobrança do plano só abre para dona e sócia, sem os códigos: OK' AS resultado;
ROLLBACK;
