-- Condições para religar o push nativo (migração 20261124002120, PLANO-BRIZU R16).
-- Roda como supabase_admin (mapa USUARIO de scripts/test-db-local.mjs), trocando
-- de papel como a API e como o app:
--   * logout pela RPC desativar_token_aparelho (service_role): desativa só as
--     linhas da conta; a de outra conta fica; repetir não faz nada; argumentos
--     inválidos dão token_invalido; só service_role executa;
--   * escrita direta de authenticated em device_tokens é recusada (INSERT e
--     UPDATE, 42501); SELECT e DELETE da própria linha continuam;
--   * vínculo caiu: membro removido da loja perde o token DAQUELA loja (o da
--     outra loja fica); quem continua cliente da loja mantém; ficha de cliente
--     desligada da conta desativa; troca de dono desativa o do dono antigo sem
--     outro vínculo; o registro depois recusa (forbidden_shop).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid();   -- dona da loja A
  v_cli uuid := gen_random_uuid();    -- cliente da loja A
  v_prof uuid := gen_random_uuid();   -- equipe das lojas A e B
  v_mista uuid := gen_random_uuid();  -- equipe e cliente da loja A
  v_dona_b uuid := gen_random_uuid(); -- dona da loja B
  v_dona_c uuid := gen_random_uuid(); -- dona da loja C, sem linha em shop_members
  v_nova_c uuid := gen_random_uuid(); -- nova dona da loja C
  v_loja uuid; v_loja_b uuid; v_loja_c uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'prova-vinculo-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_cli, v_prof, v_mista, v_dona_b, v_dona_c, v_nova_c]) AS u;
  INSERT INTO public.shops (owner_id, name, slug)
  VALUES (v_dona, 'Prova vínculo A', 'prova-vinculo-a-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug)
  VALUES (v_dona_b, 'Prova vínculo B', 'prova-vinculo-b-' || replace(v_dona_b::text, '-', ''))
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shops (owner_id, name, slug)
  VALUES (v_dona_c, 'Prova vínculo C', 'prova-vinculo-c-' || replace(v_dona_c::text, '-', ''))
  RETURNING id INTO v_loja_c;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja_b, v_dona_b, 'owner'),
    (v_loja, v_prof, 'reception'), (v_loja_b, v_prof, 'reception'), (v_loja, v_mista, 'reception')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone, user_id) VALUES
    (v_loja, 'Cliente vínculo', '11900000212', v_cli),
    (v_loja, 'Mista vínculo', '11900000213', v_mista);
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES ('dona', v_dona), ('cli', v_cli), ('prof', v_prof), ('mista', v_mista),
    ('dona_b', v_dona_b), ('dona_c', v_dona_c), ('nova_c', v_nova_c),
    ('loja', v_loja), ('loja_b', v_loja_b), ('loja_c', v_loja_c);
END $$;

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- a linha (loja, conta, token) está ativa?
CREATE FUNCTION pg_temp.ativa(_loja text, _conta text, _token text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT coalesce(bool_or(is_active), false) FROM public.device_tokens
   WHERE tenant_id = pg_temp.id(_loja) AND user_id = pg_temp.id(_conta) AND token = _token
$f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE FUNCTION pg_temp.registrar(_loja text, _conta text, _token text) RETURNS text
LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.registrar_token_aparelho(pg_temp.id(_loja), pg_temp.id(_conta), _token, 'android');
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $f$;
CREATE FUNCTION pg_temp.desativar(_conta text, _token text) RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE n integer;
BEGIN
  n := public.desativar_token_aparelho(_token, pg_temp.id(_conta));
  RETURN n::text;
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $f$;
-- uma escrita direta como o app (authenticated); devolve 'ok' ou o SQLSTATE
CREATE FUNCTION pg_temp.tentar(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE _sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(text), pg_temp.ativa(text, text, text), pg_temp.confere(boolean, text),
  pg_temp.registrar(text, text, text), pg_temp.desativar(text, text), pg_temp.tentar(text) TO PUBLIC;

CREATE TEMP TABLE tk (nome text PRIMARY KEY, v text) ON COMMIT DROP;
GRANT SELECT ON tk TO PUBLIC;
INSERT INTO tk SELECT n, 'prova-vinculo-' || n || '-' || gen_random_uuid()
  FROM unnest(ARRAY['dona', 'cli', 'prof_a', 'prof_b', 'mista', 'dona_c', 'direto']) AS n;
CREATE FUNCTION pg_temp.t(_n text) RETURNS text LANGUAGE sql STABLE AS $f$ SELECT v FROM tk WHERE nome = _n $f$;
GRANT EXECUTE ON FUNCTION pg_temp.t(text) TO PUBLIC;

-- ===== como a API: registros e logout ======================================
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true) \g /dev/null
SET LOCAL ROLE service_role;

DO $$
DECLARE r text;
BEGIN
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'dona', pg_temp.t('dona')) = 'ok', 'registro da dona');
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'cli', pg_temp.t('cli')) = 'ok', 'registro da cliente');
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'prof', pg_temp.t('prof_a')) = 'ok', 'registro da equipe em A');
  PERFORM pg_temp.confere(pg_temp.registrar('loja_b', 'prof', pg_temp.t('prof_b')) = 'ok', 'registro da equipe em B');
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'mista', pg_temp.t('mista')) = 'ok', 'registro da mista');
  PERFORM pg_temp.confere(pg_temp.registrar('loja_c', 'dona_c', pg_temp.t('dona_c')) = 'ok', 'registro da dona C');
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'dona', pg_temp.t('direto')) = 'ok', 'registro do token da escrita direta');

  -- logout: a conta errada não desativa nada; a certa desativa a dela (a
  -- chamada e a conferência em comandos separados: a conferência é STABLE e
  -- veria o retrato de antes da chamada se fosse o mesmo comando)
  r := pg_temp.desativar('cli', pg_temp.t('dona'));
  PERFORM pg_temp.confere(r = '0' AND pg_temp.ativa('loja', 'dona', pg_temp.t('dona')),
    'logout de outra conta não toca a linha da dona, veio ' || r);
  r := pg_temp.desativar('dona', pg_temp.t('dona'));
  PERFORM pg_temp.confere(r = '1' AND NOT pg_temp.ativa('loja', 'dona', pg_temp.t('dona')),
    'logout da dona desativa a linha dela, veio ' || r);
  r := pg_temp.desativar('dona', pg_temp.t('dona'));
  PERFORM pg_temp.confere(r = '0', 'logout repetido não faz nada, veio ' || r);
  PERFORM pg_temp.confere(pg_temp.desativar('dona', '') = 'token_invalido', 'logout com token vazio');
  PERFORM pg_temp.confere(pg_temp.desativar('dona', ' x') = 'token_invalido', 'logout com espaço nas pontas');
  PERFORM pg_temp.confere(pg_temp.desativar('dona', NULL) = 'token_invalido', 'logout com token nulo');
  PERFORM pg_temp.confere(pg_temp.ativa('loja', 'cli', pg_temp.t('cli')), 'o logout da dona não toca a cliente');
END $$;

RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== como o app (authenticated): escrita direta recusada =================
SELECT set_config('prova.dona', pg_temp.id('dona')::text, true) \g /dev/null
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT set_config('request.jwt.claims',
  json_build_object('role', 'authenticated', 'sub', current_setting('prova.dona'))::text, true) \g /dev/null
SET LOCAL ROLE authenticated;

DO $$
DECLARE r text;
BEGIN
  r := pg_temp.tentar(format(
    'INSERT INTO public.device_tokens (tenant_id, user_id, token, platform, is_active) VALUES (%L, %L, %L, %L, true)',
    pg_temp.id('loja'), pg_temp.id('dona'), 'prova-vinculo-insert-direto', 'android'));
  PERFORM pg_temp.confere(r = '42501', 'INSERT direto de authenticated tem de ser recusado, veio ' || r);
  r := pg_temp.tentar(format(
    'UPDATE public.device_tokens SET is_active = true, updated_at = now() WHERE token = %L', pg_temp.t('direto')));
  PERFORM pg_temp.confere(r = '42501', 'UPDATE direto de authenticated tem de ser recusado, veio ' || r);
  -- a própria linha continua legível
  PERFORM pg_temp.confere((SELECT count(*) FROM public.device_tokens WHERE token = pg_temp.t('direto')) = 1,
    'authenticated continua lendo a própria linha');
END $$;

RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== vínculo caiu =========================================================
DO $$
BEGIN
  -- exclusão em MASSA (um comando, dois membros da loja A; o gatilho é por
  -- comando): a equipe perde o token de A e mantém o de B; quem sai da equipe
  -- mas continua cliente da loja mantém o token
  DELETE FROM public.shop_members
   WHERE shop_id = pg_temp.id('loja') AND user_id IN (pg_temp.id('prof'), pg_temp.id('mista'));
  PERFORM pg_temp.confere(NOT pg_temp.ativa('loja', 'prof', pg_temp.t('prof_a')),
    'equipe removida da loja A perde o token de A');
  PERFORM pg_temp.confere(pg_temp.ativa('loja_b', 'prof', pg_temp.t('prof_b')),
    'o token da mesma pessoa na loja B continua');
  PERFORM pg_temp.confere(pg_temp.ativa('loja', 'mista', pg_temp.t('mista')),
    'quem continua cliente da loja mantém o token');

  -- ficha de cliente desligada da conta: desativa
  UPDATE public.clients SET user_id = NULL WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('cli');
  PERFORM pg_temp.confere(NOT pg_temp.ativa('loja', 'cli', pg_temp.t('cli')),
    'ficha de cliente desligada da conta desativa o token');

  -- troca de dono: o dono antigo sem outro vínculo perde o token
  UPDATE public.shops SET owner_id = pg_temp.id('nova_c') WHERE id = pg_temp.id('loja_c');
  PERFORM pg_temp.confere(NOT pg_temp.ativa('loja_c', 'dona_c', pg_temp.t('dona_c')),
    'troca de dono desativa o token do dono antigo');
END $$;

-- depois que o vínculo caiu, o registro recusa
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true) \g /dev/null
SET LOCAL ROLE service_role;
DO $$
BEGIN
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'prof', pg_temp.t('prof_a')) = 'forbidden_shop',
    'registro depois de sair da equipe: forbidden_shop');
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'cli', pg_temp.t('cli')) = 'forbidden_shop',
    'registro depois de desligar a ficha: forbidden_shop');
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== privilégios ==========================================================
DO $$
DECLARE f constant text := 'public.desativar_token_aparelho(text, uuid)';
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE')
    AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
    AND NOT has_function_privilege('public', f, 'EXECUTE')
    AND has_function_privilege('service_role', f, 'EXECUTE'), 'só service_role executa ' || f);
  PERFORM pg_temp.confere(NOT has_table_privilege('authenticated', 'public.device_tokens', 'INSERT')
    AND NOT has_table_privilege('authenticated', 'public.device_tokens', 'UPDATE')
    AND NOT has_table_privilege('anon', 'public.device_tokens', 'INSERT')
    AND has_table_privilege('authenticated', 'public.device_tokens', 'SELECT')
    AND has_table_privilege('authenticated', 'public.device_tokens', 'DELETE'),
    'authenticated sem INSERT/UPDATE em device_tokens, com SELECT e DELETE (da própria linha, pela política)');
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'device_tokens'
        AND policyname IN ('device_tokens_select_own', 'device_tokens_delete_own')) = 2,
    'ficam as políticas de leitura e exclusão da própria linha');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'device_tokens' AND cmd IN ('INSERT', 'UPDATE', 'ALL')),
    'nenhuma política de escrita (INSERT/UPDATE) em device_tokens');
  RAISE NOTICE 'OK: token do aparelho, logout pela RPC, escrita direta recusada e vínculo';
END $$;

ROLLBACK;
