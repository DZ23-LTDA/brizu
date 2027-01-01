-- Aceite dos termos com versão (20261124003449) e as telas que o pedem (20261124003477).
--
-- Prova:
--   * versão publicada e aceite não mudam nem saem, nem pelo dono do banco; só a super administração publica, com segundo fator e
--     entrada recente, e nunca para trás;
--   * ninguém aceita por outro: nem a sócia, a equipe, um estranho ou a sessão de "entrar como" pelo estabelecimento;
--   * a contestação de cartão vê a última versão que a dona ATUAL tinha aceitado, já valendo naquele instante, e só se ela traz a cláusula;
--   * versão que não exige aceite novo não pede nada; a que exige volta a pedir, e a antiga já não se aceita;
--   * o aceite sai em "baixar meus dados" e fica depois da exclusão da conta.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

DO $$
BEGIN
  IF (SELECT count(*) FROM (VALUES ('public.brizu_aceitar_termos(integer,text,uuid)'), ('public.brizu_meus_termos()'),
                                   ('public.brizu_publicar_termos(timestamptz,text,text,boolean,boolean)')) f (nome)
       WHERE has_function_privilege('authenticated', f.nome, 'EXECUTE')
         AND NOT has_function_privilege('anon', f.nome, 'EXECUTE') AND NOT has_function_privilege('service_role', f.nome, 'EXECUTE')) <> 3 THEN
    RAISE EXCEPTION 'as funções dos termos são só de quem está logado';
  END IF;
END $$;

CREATE FUNCTION pg_temp.como(_uid uuid, _sessao uuid, _sql text, _aal text DEFAULT 'aal1', _idade integer DEFAULT 60) RETURNS jsonb
LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated', 'session_id', _sessao, 'aal', _aal,
    'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch FROM clock_timestamp())::bigint - _idade)))::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := jsonb_build_object('erro', SQLERRM);
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS NULL OR _veio NOT LIKE _espera THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;
CREATE FUNCTION pg_temp.conta(_id uuid, _nome text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, encrypted_password, created_at) VALUES (_id, _nome || '-3449@teste.invalid', now(), 'x', now());
  INSERT INTO public.profiles (id, full_name) VALUES (_id, _nome) ON CONFLICT (id) DO NOTHING;
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v, _id, now(), now(), 'aal1');
  SET LOCAL session_replication_role = origin;
  RETURN v;
END $f$;
-- a pessoa aceita; devolve o erro ou "ok"
CREATE FUNCTION pg_temp.aceita(_uid uuid, _sessao uuid, _versao integer, _loja uuid DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(pg_temp.como(_uid, _sessao, format('WITH a AS (SELECT public.brizu_aceitar_termos(%L, ''primeira_entrada'', %L)) SELECT to_jsonb(count(*)) FROM a', _versao, _loja)) ->> 'erro', 'ok');
$f$;
CREATE FUNCTION pg_temp.recusa(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE _sql;
  RETURN 'passou';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid(); v_socia constant uuid := gen_random_uuid(); v_estranha constant uuid := gen_random_uuid(); v_plat constant uuid := gen_random_uuid();
  s_dona uuid; s_socia uuid; s_estranha uuid; s_plat uuid;
  v_loja uuid; v_outra uuid; v_j jsonb; v_e text; v_v2 integer;
  v_antes constant timestamptz := now() - interval '1 second';
  texto constant text := repeat('Texto de prova dos termos. ', 12);
  publicar constant text := 'SELECT to_jsonb(public.brizu_publicar_termos(%L, ''Mudou o item de prova.'', %L, %L, true))';
BEGIN
  s_dona := pg_temp.conta(v_dona, 'dona'); s_socia := pg_temp.conta(v_socia, 'socia'); s_estranha := pg_temp.conta(v_estranha, 'estranha'); s_plat := pg_temp.conta(v_plat, 'plat');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.user_roles (user_id, role) VALUES (v_plat, 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone) VALUES
    (ARRAY['barbearia'], v_dona, 'Prova 3449', 'prova-3449-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone) VALUES
    (ARRAY['barbearia'], v_estranha, 'Prova 3449 B', 'prova-3449-b-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_outra;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_socia, 'owner');
  SET LOCAL session_replication_role = origin;

  -- ── a versão 1 é a que vale, todo mundo lê, e ninguém nasce tendo aceitado
  IF private.brizu_termos_em_vigor() <> 1 OR private.brizu_termos_exigidos() <> 1 THEN RAISE EXCEPTION 'a versão 1 não está em vigor'; END IF;
  SET LOCAL ROLE anon;
  IF (SELECT count(*) FROM public.brizu_termos_versoes) <> 1 THEN RAISE EXCEPTION 'visitante não lê os termos'; END IF;
  RESET ROLE;
  v_j := pg_temp.como(v_dona, s_dona, 'SELECT public.brizu_meus_termos()');
  IF NOT (v_j ->> 'falta_eu')::boolean OR (v_j ->> 'ja_aceitou')::boolean OR v_j -> 'faltam_lojas' -> 0 ->> 'id' <> v_loja::text OR jsonb_array_length(v_j -> 'faltam_lojas') <> 1 THEN RAISE EXCEPTION 'pendência da dona: %', v_j; END IF;
  -- a sócia aceita por ela, e a tela não pede a loja a ela
  v_j := pg_temp.como(v_socia, s_socia, 'SELECT public.brizu_meus_termos()');
  IF NOT (v_j ->> 'falta_eu')::boolean OR v_j -> 'faltam_lojas' <> '[]'::jsonb THEN RAISE EXCEPTION 'pendência da sócia: %', v_j; END IF;

  -- ── ninguém aceita por outro
  FOREACH v_e IN ARRAY ARRAY[v_socia || ' ' || s_socia, v_estranha || ' ' || s_estranha, v_plat || ' ' || s_plat] LOOP
    PERFORM pg_temp.quer('ATAQUE: aceite pelo estabelecimento alheio', pg_temp.aceita(split_part(v_e, ' ', 1)::uuid, split_part(v_e, ' ', 2)::uuid, 1, v_loja), '%só a dona%');
  END LOOP;
  INSERT INTO private.brizu_sessao_confirmada (session_id, user_id, meio) VALUES (s_dona, v_dona, 'suporte');
  PERFORM pg_temp.quer('ATAQUE: entrar como aceita', pg_temp.aceita(v_dona, s_dona, 1, v_loja), '%só a própria pessoa%');
  v_j := pg_temp.como(v_dona, s_dona, 'SELECT public.brizu_meus_termos()');
  IF (v_j ->> 'falta_eu')::boolean OR v_j -> 'faltam_lojas' <> '[]'::jsonb THEN RAISE EXCEPTION 'entrar como vê o pedido de aceite: %', v_j; END IF;
  DELETE FROM private.brizu_sessao_confirmada WHERE session_id = s_dona;
  PERFORM pg_temp.quer('ATAQUE: sessão encerrada aceita', pg_temp.aceita(v_dona, gen_random_uuid(), 1, v_loja), '%só a própria pessoa%');
  FOREACH v_e IN ARRAY ARRAY['0', '2', '-1'] LOOP
    PERFORM pg_temp.quer('versão que não existe', pg_temp.aceita(v_dona, s_dona, v_e::integer), '%versão antiga%');
  END LOOP;
  IF EXISTS (SELECT 1 FROM private.brizu_termos_aceites WHERE user_id IN (v_dona, v_socia, v_estranha, v_plat)) THEN RAISE EXCEPTION 'uma recusa gravou aceite'; END IF;

  -- ── a dona aceita por ela e pelo estabelecimento, uma vez
  IF private.brizu_termos_aceitos(v_loja, now()) IS NOT NULL THEN RAISE EXCEPTION 'loja sem aceite tem versão'; END IF;
  PERFORM pg_temp.quer('dona', pg_temp.aceita(v_dona, s_dona, 1, v_loja), 'ok');
  PERFORM pg_temp.quer('segundo clique', pg_temp.aceita(v_dona, s_dona, 1, v_loja), 'ok');
  IF (SELECT count(*) FROM private.brizu_termos_aceites WHERE user_id = v_dona) <> 2 THEN RAISE EXCEPTION 'aceite repetido virou linha nova'; END IF;
  -- a versão 1 não traz a cláusula: aceita, e mesmo assim a contestação não vê versão nenhuma
  IF private.brizu_termos_aceitos(v_loja, now()) IS NOT NULL THEN RAISE EXCEPTION 'versão sem a cláusula vale para a contestação'; END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.brizu_termos_versoes SET clausula_contestacao = true WHERE numero = 1;
  SET LOCAL session_replication_role = origin;
  IF private.brizu_termos_aceitos(v_loja, now()) IS DISTINCT FROM 1 OR private.brizu_termos_aceitos(v_loja, v_antes) IS NOT NULL OR private.brizu_termos_aceitos(v_outra, now()) IS NOT NULL THEN
    RAISE EXCEPTION 'a versão do estabelecimento está errada';
  END IF;
  v_j := pg_temp.como(v_dona, s_dona, 'SELECT public.brizu_meus_termos()');
  IF (v_j ->> 'falta_eu')::boolean OR v_j -> 'faltam_lojas' <> '[]'::jsonb THEN RAISE EXCEPTION 'quem aceitou ainda vê o pedido: %', v_j; END IF;
  IF NOT (v_j ->> 'ja_aceitou')::boolean THEN RAISE EXCEPTION 'o aceite anterior não aparece'; END IF;
  PERFORM pg_temp.quer('sócia por ela', pg_temp.aceita(v_socia, s_socia, 1), 'ok');
  IF (public.exportar_dados_do_titular(v_dona, NULL, NULL))::text NOT LIKE '%termos_aceitos%primeira_entrada%' THEN RAISE EXCEPTION 'a exportação não traz o aceite'; END IF;

  -- ── publicar
  PERFORM pg_temp.quer('ATAQUE: dona publica', pg_temp.como(v_dona, s_dona, format(publicar, now() + interval '1 hour', texto, true), 'aal2') ->> 'erro', 'forbidden');
  PERFORM pg_temp.quer('ATAQUE: sem segundo fator', pg_temp.como(v_plat, s_plat, format(publicar, now() + interval '1 hour', texto, true)) ->> 'erro', 'forbidden');
  UPDATE auth.sessions SET aal = 'aal2' WHERE id = s_plat;
  PERFORM pg_temp.quer('entrada antiga', pg_temp.como(v_plat, s_plat, format(publicar, now() + interval '1 hour', texto, true), 'aal2', 86400) ->> 'erro', 'LOGIN_RECENTE_NECESSARIO');
  PERFORM pg_temp.quer('para trás', pg_temp.como(v_plat, s_plat, format(publicar, now() - interval '1 minute', texto, true), 'aal2') ->> 'erro', '%a partir de agora%');
  PERFORM pg_temp.quer('ATAQUE: cláusula do dinheiro sem pedir aceite', pg_temp.como(v_plat, s_plat, format(publicar, now() + interval '30 days', texto, false), 'aal2') ->> 'erro', '%clausula_pede_aceite%');
  v_v2 := pg_temp.como(v_plat, s_plat, format(publicar, now() + interval '30 days', texto, true), 'aal2')::text::integer;
  IF v_v2 IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'a segunda versão saiu %', v_v2; END IF;
  PERFORM pg_temp.quer('antes da última', pg_temp.como(v_plat, s_plat, format(publicar, now() + interval '29 days', texto, true), 'aal2') ->> 'erro', '%depois da anterior%');
  IF NOT EXISTS (SELECT 1 FROM public.platform_audit_log WHERE action = 'termos.publicados' AND actor_id = v_plat) THEN RAISE EXCEPTION 'publicar não deixou registro'; END IF;
  -- publicada, mas ainda não vale: ninguém é cobrado, e quem quiser já aceita
  IF private.brizu_termos_em_vigor() <> 1 THEN RAISE EXCEPTION 'versão futura já vale'; END IF;
  PERFORM pg_temp.quer('aceite antecipado', pg_temp.aceita(v_dona, s_dona, 2, v_loja), 'ok');
  IF private.brizu_termos_aceitos(v_loja, now()) <> 1 OR private.brizu_termos_aceitos(v_loja, now() + interval '31 days') <> 2 THEN RAISE EXCEPTION 'a cláusula valeu antes da data'; END IF;

  -- ── nada muda depois de publicado ou aceito, nem pelo dono do banco
  FOREACH v_e IN ARRAY ARRAY['UPDATE public.brizu_termos_versoes SET texto = texto', 'DELETE FROM public.brizu_termos_versoes', 'TRUNCATE public.brizu_termos_versoes CASCADE',
                             'UPDATE private.brizu_termos_aceites SET aceito_em = now()', 'DELETE FROM private.brizu_termos_aceites', 'TRUNCATE private.brizu_termos_aceites'] LOOP
    PERFORM pg_temp.quer('ATAQUE: ' || v_e, pg_temp.recusa(v_e), '%não mudam%');
  END LOOP;
  -- quem limpa um estabelecimento sem aceite varre todas as tabelas dele: sem linha nenhuma, não há o que recusar
  PERFORM pg_temp.quer('limpeza sem aceite', pg_temp.recusa(format('DELETE FROM private.brizu_termos_aceites WHERE shop_id = %L', v_outra)), 'passou');
  PERFORM pg_temp.quer('ATAQUE: apagar o aceite de um só', pg_temp.recusa(format('DELETE FROM private.brizu_termos_aceites WHERE shop_id = %L', v_loja)), '%não mudam%');
  FOREACH v_e IN ARRAY ARRAY['UPDATE public.brizu_termos_versoes SET texto = texto', 'INSERT INTO public.brizu_termos_versoes (numero, vale_desde, resumo, texto, exige_novo_aceite) VALUES (9, now(), ''x'', ''x'', true)',
                             'INSERT INTO private.brizu_termos_aceites (user_id, versao, tela) VALUES (gen_random_uuid(), 1, ''cadastro'')', 'SELECT 1 FROM private.brizu_termos_aceites'] LOOP
    PERFORM pg_temp.quer('ATAQUE pela API: ' || v_e, pg_temp.como(v_plat, s_plat, v_e, 'aal2') ->> 'erro', '%permission denied%');
  END LOOP;

  -- ── versão sem aceite novo não pede nada; a que exige volta a pedir, e a antiga não serve mais
  SET LOCAL session_replication_role = replica;
  UPDATE public.brizu_termos_versoes SET vale_desde = now() - interval '2 hours', exige_novo_aceite = false, clausula_contestacao = false WHERE numero = 2;
  SET LOCAL session_replication_role = origin;
  IF (pg_temp.como(v_socia, s_socia, 'SELECT public.brizu_meus_termos()') ->> 'falta_eu')::boolean THEN RAISE EXCEPTION 'correção sem efeito pediu aceite'; END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.brizu_termos_versoes SET exige_novo_aceite = true, clausula_contestacao = true WHERE numero = 2;
  SET LOCAL session_replication_role = origin;
  v_j := pg_temp.como(v_socia, s_socia, 'SELECT public.brizu_meus_termos()');
  IF NOT (v_j ->> 'falta_eu')::boolean OR NOT (v_j ->> 'ja_aceitou')::boolean THEN RAISE EXCEPTION 'a versão nova não pediu aceite: %', v_j; END IF;
  PERFORM pg_temp.quer('versão que já não vale', pg_temp.aceita(v_socia, s_socia, 1), '%versão antiga%');

  -- ── a dona nova não herda o aceite da antiga
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET owner_id = v_socia WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  IF private.brizu_termos_aceitos(v_loja, now()) IS NOT NULL THEN RAISE EXCEPTION 'ATAQUE: a dona nova responde pelo aceite da antiga'; END IF;
  PERFORM pg_temp.quer('a antiga já não aceita', pg_temp.aceita(v_dona, s_dona, 2, v_loja), '%só a dona%');
  PERFORM pg_temp.quer('a nova aceita', pg_temp.aceita(v_socia, s_socia, 2, v_loja), 'ok');
  IF private.brizu_termos_aceitos(v_loja, now()) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'o aceite da dona nova não valeu'; END IF;

  -- ── a última aceita retirou a cláusula: a de antes não volta a valer
  SET LOCAL session_replication_role = replica;
  INSERT INTO private.brizu_termos_aceites (user_id, versao, shop_id, tela) VALUES (v_socia, 1, v_loja, 'primeira_entrada');
  UPDATE public.brizu_termos_versoes SET clausula_contestacao = false WHERE numero = 2;
  SET LOCAL session_replication_role = origin;
  IF private.brizu_termos_aceitos(v_loja, now()) IS NOT NULL THEN RAISE EXCEPTION 'ATAQUE: cláusula retirada continua cobrando'; END IF;

  -- ── conta excluída: a prova fica, só com o identificador
  DELETE FROM auth.users WHERE id = v_dona;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_termos_aceites WHERE user_id = v_dona) THEN RAISE EXCEPTION 'a prova sumiu com a conta'; END IF;
END $$;

SELECT 'ok: aceite dos termos' AS resultado;
ROLLBACK;
