-- Ramo do estabelecimento, papel por papel (migração 20261124003451), no banco EM VIGOR:
--   1) dona e sócia trocam ou confirmam o ramo, e o aviso sai;
--   2) ATAQUE: a administração pode gravar o ramo (is_shop_owner a inclui), mas isso não apaga o aviso da dona;
--   3) ATAQUE: gerência, recepção, profissional, cliente, estranho, ex-membro e anon não mudam o ramo;
--   4) ATAQUE: ninguém liga nem desliga a marca direto pela API;
--   5) ATAQUE: ninguém chama pela API os dois resgates, a criação pela plataforma nem as rotinas internas;
--   6) quem cria o próprio estabelecimento sem ramo, ou com um que não existe, é recusado.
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
-- roda como a pessoa e desfaz: devolve o valor da primeira linha, 'nada' se não houve linha, ou o código da recusa
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_valor text; v_n bigint; v_ret text;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE _quem WHEN 'anon' THEN '{"role":"anon"}'
    ELSE jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(_quem))::text END, true);
  EXECUTE CASE _quem WHEN 'anon' THEN 'SET LOCAL ROLE anon' ELSE 'SET LOCAL ROLE authenticated' END;
  BEGIN
    EXECUTE _sql INTO v_valor;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_ret := CASE WHEN v_n = 0 THEN 'nada' ELSE v_valor END;
    RAISE EXCEPTION USING ERRCODE = 'ZM001';
  EXCEPTION
    WHEN SQLSTATE 'ZM001' THEN NULL;
    WHEN OTHERS THEN v_ret := SQLSTATE;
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
  SELECT i.id, 'prova-ramo-' || i.id || '@teste.invalid', now() FROM ids i;
  INSERT INTO public.shops (ramos, ramos_a_confirmar, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], true, pg_temp.id('dona'), 'Prova Ramo', 'prova-ramo-' || gen_random_uuid(),
          now() + interval '10 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('socia'), 'owner'),
    (v_loja, pg_temp.id('administracao'), 'admin'), (v_loja, pg_temp.id('gerencia'), 'manager'),
    (v_loja, pg_temp.id('recepcao'), 'reception'), (v_loja, pg_temp.id('profissional'), 'professional'),
    (v_loja, pg_temp.id('ex_membro'), 'manager');
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Prova', pg_temp.id('profissional'));
  INSERT INTO public.clients (shop_id, name, phone, user_id, auth_user_id)
  VALUES (v_loja, 'Cliente Prova', '+5511900000002', pg_temp.id('cliente'), pg_temp.id('cliente'));
  SET LOCAL session_replication_role = origin;
  -- saiu da equipe como sai de verdade, com os gatilhos ligados
  DELETE FROM public.shop_members WHERE shop_id = v_loja AND user_id = pg_temp.id('ex_membro');
END $monta$;

SET SESSION AUTHORIZATION authenticator;

-- 1) a 3): o que sobra da marca depois de gravar o ramo, igual ou outro
SELECT pg_temp.igual(x.caso || ' ' || p.quem, pg_temp.como(p.quem, format(
         'UPDATE public.shops SET ramos = %L WHERE id = %L RETURNING ramos_a_confirmar::text', x.ramos, pg_temp.id('loja'))), p.certo)
  FROM (VALUES ('dona', 'false'), ('socia', 'false'), ('administracao', 'true'), ('gerencia', 'nada'), ('recepcao', 'nada'),
               ('profissional', 'nada'), ('cliente', 'nada'), ('estranho', 'nada'), ('ex_membro', 'nada'), ('anon', '42501')) p(quem, certo)
 CROSS JOIN (VALUES ('confirma', '{barbearia}'), ('troca', '{tattoo,salao}')) x(caso, ramos);

-- 4) e 5)
SELECT pg_temp.igual(x.caso || ' ' || p.quem, pg_temp.como(p.quem, x.pedido), '42501')
  FROM (SELECT i.nome FROM ids i WHERE i.nome <> 'loja' UNION ALL SELECT 'anon') p(quem)
 CROSS JOIN (VALUES
   ('marca', format('UPDATE public.shops SET ramos_a_confirmar = false WHERE id = %L RETURNING 1', pg_temp.id('loja'))),
   ('marca junto do ramo', format('UPDATE public.shops SET ramos = ''{tattoo}'', ramos_a_confirmar = false WHERE id = %L RETURNING 1', pg_temp.id('loja'))),
   ('resgate do pré-cadastro', format('SELECT r.error FROM public.redeem_pre_registration_claim(''x'', %L, ''{tattoo}'') r', pg_temp.id('estranho'))),
   ('resgate do importado', format('SELECT r.error FROM public.redeem_shop_claim_invite(''x'', %L, ''{tattoo}'') r', pg_temp.id('estranho'))),
   ('criação pela plataforma', format('SELECT public.brizu_plataforma_iniciar_loja(gen_random_uuid(), %L, ''{}'')::text', pg_temp.id('dona'))),
   ('conclusão pela plataforma', format('SELECT public.brizu_plataforma_concluir_loja(gen_random_uuid(), %1$L, %1$L)::text', pg_temp.id('dona'))),
   ('rotina interna', 'SELECT private.create_shop_with_owner(''Ataque'', ''ataque-3451'', NULL, ''{tattoo}'')::text'),
   ('ramos escolhidos', 'SELECT private.brizu_ramos_escolhidos(''{tattoo}'')::text')) x(caso, pedido);

-- 6)
SELECT pg_temp.igual('cria com ' || coalesce(x.ramos, 'nada') || ' ' || p.quem, pg_temp.como(p.quem, format(
         'SELECT public.brizu_criar_empresa(''Prova Nova'', ''prova-nova-3451'', %L)::text', x.ramos)), '22023')
  FROM (SELECT i.nome FROM ids i WHERE i.nome <> 'loja') p(quem)
 CROSS JOIN (VALUES (NULL), ('{}'), ('{padaria}'), ('{tattoo,padaria}')) x(ramos);
SELECT pg_temp.igual('cria sem conta', pg_temp.como('anon',
  'SELECT public.brizu_criar_empresa(''Prova Nova'', ''prova-nova-3451'', ''{tattoo}'')::text'), '42501');

RESET SESSION AUTHORIZATION;
DO $$ BEGIN RAISE NOTICE 'ramo-por-papel: OK'; END $$;
ROLLBACK;
