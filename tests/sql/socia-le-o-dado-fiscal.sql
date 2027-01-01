-- Item 1.315 (20261124003585): a sócia lê o CNPJ e a razão social, e só a dona principal grava.
--   1. a porta abre para dona e sócia, com pode_editar certo; o resto da equipe, cliente, estranho e dona de outro são recusados;
--   2. o servidor recusa a gravação da sócia, mesmo sem passar pela tela, e a dona principal grava;
--   3. a sócia segue gravando o resto do cadastro, como a tela grava (sem os dois campos);
--   4. o suporte não chama a porta pela API;
--   5. a resposta não traz e-mail, conexão do WhatsApp nem assinatura antiga.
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
SELECT id, 'fiscal-' || id || '@teste.invalid', now(), now() FROM ids
 WHERE nome NOT IN ('loja', 'outra_loja', 'equipe_s', 'suporte_s');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (pg_temp.id('equipe_s'), pg_temp.id('equipe'), now(), now(), 'aal2');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('equipe'), 'super_admin');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, trial_ends_at, cnpj, legal_name, email)
SELECT ARRAY['barbearia'], pg_temp.id(l), pg_temp.id(d), 'Prova fiscal', 'prova-fiscal-' || pg_temp.id(l), now() + interval '10 days',
       '11222333000181', 'Razão', 'fiscal@teste.invalid'
  FROM (VALUES ('loja', 'dona'), ('outra_loja', 'dona_de_outro')) AS x(l, d);
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.id(l), pg_temp.id(p), r::public.member_role
  FROM (VALUES ('loja', 'dona', 'owner'), ('loja', 'socia', 'owner'), ('loja', 'admin', 'admin'), ('loja', 'gerente', 'manager'),
               ('loja', 'recepcao', 'reception'), ('loja', 'profissional', 'professional'),
               ('outra_loja', 'dona_de_outro', 'owner')) AS x(l, p, r);
INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (pg_temp.id('loja'), 'Cliente', '+5511900003585', pg_temp.id('cliente'));
SET LOCAL session_replication_role = origin;
-- o suporte entra na conta da dona, no estabelecimento dela
ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.brizu_barrar_sessao_revogada';
CREATE TEMP TABLE aberta ON COMMIT DROP AS
  SELECT (public.brizu_suporte_preparar(pg_temp.id('equipe'), pg_temp.id('equipe_s'), pg_temp.id('dona'), pg_temp.id('loja'),
                                        'prova') ->> 'id')::uuid AS id;
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (pg_temp.id('suporte_s'), pg_temp.id('dona'), now(), now(), 'aal1');
SELECT public.brizu_suporte_ligar(id, pg_temp.id('suporte_s')) IS NOT NULL AS ligado FROM aberta;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;
DO $$
DECLARE
  q text;
  campo text;
  v_loja constant uuid := pg_temp.id('loja');
  v_le constant text := format('SELECT concat_ws(''|'', cnpj, legal_name, pode_editar) FROM public.get_shop_sensitive_settings(%L)', v_loja);
  v_grava constant text := format('WITH g AS (UPDATE public.shops SET %%s WHERE id = %L RETURNING id) SELECT count(*) FROM g', v_loja);
BEGIN
  -- 1) quem lê
  PERFORM pg_temp.confere('a dona principal', pg_temp.como('dona', v_le), '11222333000181|Razão|t');
  PERFORM pg_temp.confere('a sócia', pg_temp.como('socia', v_le), '11222333000181|Razão|f');
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'profissional', 'cliente', 'estranho', 'dona_de_outro', 'anon'] LOOP
    PERFORM pg_temp.confere('ATAQUE: ' || q || ' na porta fiscal', pg_temp.como(q, v_le), 'SEM PERMISSÃO');
  END LOOP;
  -- 2) quem grava
  FOREACH campo IN ARRAY ARRAY['cnpj = ''11444777000161''', 'legal_name = ''Trocada''', 'cnpj = NULL'] LOOP
    FOREACH q IN ARRAY ARRAY['socia', 'admin'] LOOP
      PERFORM pg_temp.confere('ATAQUE: ' || q || ' grava ' || campo, pg_temp.como(q, format(v_grava, campo)), 'SEM PERMISSÃO');
    END LOOP;
  END LOOP;
  PERFORM pg_temp.confere('nada mudou', pg_temp.como('dona', v_le), '11222333000181|Razão|t');
  -- 3) o resto do cadastro
  PERFORM pg_temp.confere('a sócia grava o resto', pg_temp.como('socia', format(v_grava, 'name = ''Novo nome'', phone = ''11900000000''')), '1');
  PERFORM pg_temp.confere('a dona principal grava o fiscal', pg_temp.como('dona', format(v_grava, 'cnpj = ''11444777000161'', legal_name = ''Nova''')), '1');
  PERFORM pg_temp.confere('e a sócia lê o novo', pg_temp.como('socia', v_le), '11444777000161|Nova|f');
END $$;
-- 4) o gancho que a API roda antes de cada pedido
SELECT set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', pg_temp.id('dona'), 'session_id', pg_temp.id('suporte_s'))::text, true) IS NOT NULL,
       set_config('request.path', '/rpc/get_shop_sensitive_settings', true) IS NOT NULL, set_config('request.method', 'POST', true) IS NOT NULL;
SET LOCAL ROLE authenticated;
DO $$
DECLARE v text := 'passou';
BEGIN
  BEGIN
    PERFORM public.brizu_barrar_sessao_revogada();
  EXCEPTION WHEN OTHERS THEN v := SQLERRM;
  END;
  PERFORM pg_temp.confere('o suporte na porta fiscal', v, 'suporte_nao_pode');
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- 5) o que a porta devolve
SELECT pg_temp.confere('campos da porta fiscal', pg_get_function_result('public.get_shop_sensitive_settings(uuid)'::regprocedure),
  'TABLE(cnpj text, legal_name text, pode_editar boolean)');

SELECT 'a sócia lê o dado fiscal, e só a dona principal grava: OK' AS resultado;
ROLLBACK;
