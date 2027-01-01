-- Ninguém cria "Corte", "Barba" e "Profissional da casa" num estabelecimento vazio (migração 20261124003398), no banco EM
-- VIGOR. ATAQUE: dona, sócia, administração, gerência, recepção, profissional, cliente, estranho, ex-membro, anon e o
-- servidor chamam public.ensure_shop_defaults: a função não existe, com nenhum argumento, e o estabelecimento continua vazio.
-- Roda numa transação e DESFAZ tudo, como supabase_admin (a prova por papel precisa de authenticator).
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
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN
    RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo;
  END IF;
END $f$;
-- 'ok' ou o código da recusa
CREATE FUNCTION pg_temp.como(_quem text, _papel text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_ret text := 'ok';
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_strip_nulls(jsonb_build_object('role', _papel, 'sub', pg_temp.id(_quem)))::text, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
  BEGIN
    EXECUTE _sql;
  EXCEPTION WHEN OTHERS THEN v_ret := SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_ret;
END $f$;

DO $monta$
DECLARE v_loja uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO ids SELECT n, gen_random_uuid() FROM unnest(ARRAY['dona', 'socia', 'administracao', 'gerencia', 'recepcao',
    'profissional', 'cliente', 'estranho', 'ex_membro']) n;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT i.id, 'prova-3398-' || i.id || '@teste.invalid', now() FROM ids i;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  VALUES (ARRAY['tattoo'], pg_temp.id('dona'), 'Prova 3398', 'prova-3398-' || gen_random_uuid(), now() + interval '10 days')
  RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  -- a ficha do profissional não entra: o estabelecimento tem de estar vazio
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'),
    (v_loja, pg_temp.id('administracao'), 'admin'), (v_loja, pg_temp.id('gerencia'), 'manager'),
    (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('profissional'), 'professional'),
    (v_loja, pg_temp.id('ex_membro'), 'manager');
  INSERT INTO public.clients (shop_id, name, phone, user_id, auth_user_id)
  VALUES (v_loja, 'Cliente Prova', '+5511900000003', pg_temp.id('cliente'), pg_temp.id('cliente'));
  SET LOCAL session_replication_role = origin;
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('ex_membro');
END $monta$;

SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.igual(coalesce(p.quem, p.papel) || ' chama', pg_temp.como(p.quem, p.papel,
         format('SELECT public.ensure_shop_defaults(%L::uuid)', pg_temp.id('loja'))), '42883')
  FROM (SELECT i.nome, 'authenticated' FROM ids i WHERE i.nome <> 'loja'
        UNION ALL VALUES (NULL, 'anon'), (NULL, 'service_role')) p(quem, papel);
RESET SESSION AUTHORIZATION;

SELECT pg_temp.igual('nenhuma função com esse nome', (SELECT count(*)::text FROM pg_proc WHERE proname = 'ensure_shop_defaults'), '0');
SELECT pg_temp.igual('sem serviço', (SELECT count(*)::text FROM public.services WHERE shop_id = pg_temp.id('loja')), '0');
SELECT pg_temp.igual('sem profissional', (SELECT count(*)::text FROM public.professionals WHERE shop_id = pg_temp.id('loja')), '0');

DO $$ BEGIN RAISE NOTICE 'servicos-padrao-nao-voltam: OK'; END $$;
ROLLBACK;
