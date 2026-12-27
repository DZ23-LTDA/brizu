-- Troca atômica de dono do token de push (migração 20261124002110). Como a API
-- chama: sessão authenticator e papel service_role (roda como supabase_admin,
-- no mapa USUARIO de scripts/test-db-local.mjs).
--   * primeiro registro: uma linha ativa;
--   * o mesmo aparelho passa para outra conta da loja: a antiga desativa, a
--     nova ativa — exatamente uma ativa por token;
--   * volta para a primeira conta: reativa a linha dela (upsert), a outra
--     desativa;
--   * a mesma conta noutra loja: só a da última loja fica ativa;
--   * conta que não pertence à loja: forbidden_shop (42501), nada muda;
--   * argumentos inválidos (token vazio, com espaço nas pontas, longo demais,
--     plataforma fora da lista, nulos): token_invalido, nada muda;
--   * falha forçada no meio (gravação da linha nova recusada depois de
--     desativar a antiga): nada parcial, a antiga continua ativa;
--   * o índice único parcial recusa uma segunda linha ativa gravada direto;
--   * só service_role executa.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid();     -- dona da loja A e membro da loja B
  v_cli uuid := gen_random_uuid();      -- cliente da loja A
  v_fora uuid := gen_random_uuid();     -- sem vínculo
  v_dona_b uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_dona, 'prova-token-dona-' || v_dona || '@teste.invalid'),
    (v_cli, 'prova-token-cli-' || v_cli || '@teste.invalid'),
    (v_fora, 'prova-token-fora-' || v_fora || '@teste.invalid'),
    (v_dona_b, 'prova-token-dona-b-' || v_dona_b || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova token A', 'prova-token-a-' || replace(v_dona::text, '-', ''))
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova token B', 'prova-token-b-' || replace(v_dona_b::text, '-', ''))
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja_b, v_dona_b, 'owner'), (v_loja_b, v_dona, 'admin')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone, user_id)
  VALUES (v_loja, 'Cliente token', '11900000211', v_cli);
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES ('dona', v_dona), ('cli', v_cli), ('fora', v_fora),
    ('loja', v_loja), ('loja_b', v_loja_b);
END $$;

-- falha forçada no meio: a gravação da linha nova é recusada quando ligada
CREATE FUNCTION pg_temp.falha_forcada() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF current_setting('brizu_teste.falhar_token', true) = 'sim' THEN
    RAISE EXCEPTION 'falha forçada na gravação do token';
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER prova_falha_forcada_token BEFORE INSERT OR UPDATE ON public.device_tokens
  FOR EACH ROW WHEN (NEW.is_active) EXECUTE FUNCTION pg_temp.falha_forcada();

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE FUNCTION pg_temp.ativas(_token text) RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT count(*)::int FROM public.device_tokens WHERE token = _token AND is_active
$f$;
CREATE FUNCTION pg_temp.dono_ativo(_token text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT string_agg(i.nome || '@' || l.nome, ',')
    FROM public.device_tokens AS d
    JOIN ids AS i ON i.id = d.user_id
    JOIN ids AS l ON l.id = d.tenant_id
   WHERE d.token = _token AND d.is_active
$f$;
CREATE FUNCTION pg_temp.linhas(_token text) RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT count(*)::int FROM public.device_tokens WHERE token = _token
$f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
-- registra como a API; devolve 'ok' ou o código do erro
CREATE FUNCTION pg_temp.registrar(_loja text, _conta text, _token text, _plataforma text DEFAULT 'android')
RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.registrar_token_aparelho(pg_temp.id(_loja), pg_temp.id(_conta), _token, _plataforma);
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(text), pg_temp.ativas(text), pg_temp.dono_ativo(text),
  pg_temp.linhas(text), pg_temp.confere(boolean, text), pg_temp.registrar(text, text, text, text) TO PUBLIC;

-- daqui em diante, como a API: sessão authenticator, papel service_role
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true) \g /dev/null
SET LOCAL ROLE service_role;

DO $$
DECLARE r text; t constant text := 'prova-token-' || gen_random_uuid();
BEGIN
  -- primeiro registro
  r := pg_temp.registrar('loja', 'dona', t);
  PERFORM pg_temp.confere(r = 'ok' AND pg_temp.ativas(t) = 1 AND pg_temp.dono_ativo(t) = 'dona@loja',
    'primeiro registro: uma ativa da dona, veio ' || r);
  -- de novo, a mesma conta e loja: continua uma linha só (upsert)
  r := pg_temp.registrar('loja', 'dona', t, 'ios');
  PERFORM pg_temp.confere(r = 'ok' AND pg_temp.ativas(t) = 1 AND pg_temp.linhas(t) = 1,
    'registro repetido: uma linha só, veio ' || r);
  -- o aparelho passa para a cliente
  r := pg_temp.registrar('loja', 'cli', t);
  PERFORM pg_temp.confere(r = 'ok' AND pg_temp.ativas(t) = 1 AND pg_temp.dono_ativo(t) = 'cli@loja',
    'troca de dono: só a cliente ativa, veio ' || r || ' / ' || coalesce(pg_temp.dono_ativo(t), 'nenhuma'));
  -- volta para a dona: reativa a linha dela
  r := pg_temp.registrar('loja', 'dona', t);
  PERFORM pg_temp.confere(r = 'ok' AND pg_temp.ativas(t) = 1 AND pg_temp.dono_ativo(t) = 'dona@loja'
    AND pg_temp.linhas(t) = 2, 'volta para a dona: reativa a linha dela, veio ' || r);
  -- a mesma conta noutra loja: só a da última loja fica ativa
  r := pg_temp.registrar('loja_b', 'dona', t);
  PERFORM pg_temp.confere(r = 'ok' AND pg_temp.ativas(t) = 1 AND pg_temp.dono_ativo(t) = 'dona@loja_b',
    'mesma conta noutra loja: só a última ativa, veio ' || r);

  -- conta que não pertence à loja: forbidden_shop, nada muda
  r := pg_temp.registrar('loja', 'fora', t);
  PERFORM pg_temp.confere(r = 'forbidden_shop' AND pg_temp.dono_ativo(t) = 'dona@loja_b',
    'conta fora da loja: forbidden_shop sem mudar nada, veio ' || r);
  -- a cliente da loja A não pertence à loja B
  r := pg_temp.registrar('loja_b', 'cli', t);
  PERFORM pg_temp.confere(r = 'forbidden_shop' AND pg_temp.dono_ativo(t) = 'dona@loja_b',
    'cliente de outra loja: forbidden_shop, veio ' || r);

  -- argumentos inválidos: token_invalido, nada muda
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'cli', '') = 'token_invalido', 'token vazio');
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'cli', ' ' || t) = 'token_invalido', 'token com espaço nas pontas');
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'cli', repeat('x', 4097)) = 'token_invalido', 'token longo demais');
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'cli', t, 'windows') = 'token_invalido', 'plataforma fora da lista');
  PERFORM pg_temp.confere(pg_temp.registrar('loja', 'cli', NULL) = 'token_invalido', 'token nulo');
  PERFORM pg_temp.confere(pg_temp.dono_ativo(t) = 'dona@loja_b', 'argumentos inválidos não podem mudar nada');

  -- falha forçada no meio (a linha nova não grava depois de desativar a
  -- antiga): nada parcial, a antiga continua ativa
  PERFORM set_config('brizu_teste.falhar_token', 'sim', true);
  r := pg_temp.registrar('loja', 'cli', t);
  PERFORM set_config('brizu_teste.falhar_token', 'nao', true);
  PERFORM pg_temp.confere(r LIKE 'falha forçada%' AND pg_temp.ativas(t) = 1 AND pg_temp.dono_ativo(t) = 'dona@loja_b',
    'falha no meio: nada parcial, a dona@loja_b continua a única ativa, veio ' || r || ' / ' || coalesce(pg_temp.dono_ativo(t), 'nenhuma'));
END $$;

RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== o índice único parcial recusa uma segunda linha ativa gravada direto
DO $$
DECLARE t constant text := 'prova-token-direto-' || gen_random_uuid();
BEGIN
  INSERT INTO public.device_tokens (tenant_id, user_id, token, platform, is_active)
  VALUES (pg_temp.id('loja'), pg_temp.id('dona'), t, 'android', true);
  BEGIN
    INSERT INTO public.device_tokens (tenant_id, user_id, token, platform, is_active)
    VALUES (pg_temp.id('loja'), pg_temp.id('cli'), t, 'android', true);
    RAISE EXCEPTION 'FALHOU: duas linhas ativas no mesmo token foram aceitas (falta o índice único parcial)';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- inativa pode repetir o token (o índice é só das ativas)
  INSERT INTO public.device_tokens (tenant_id, user_id, token, platform, is_active)
  VALUES (pg_temp.id('loja'), pg_temp.id('cli'), t, 'android', false);
  PERFORM pg_temp.confere(pg_temp.ativas(t) = 1 AND pg_temp.linhas(t) = 2, 'o índice vale só para as ativas');
END $$;

-- ===== quem executa
DO $$
DECLARE f constant text := 'public.registrar_token_aparelho(uuid, uuid, text, text)';
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE')
    AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
    AND NOT has_function_privilege('public', f, 'EXECUTE')
    AND has_function_privilege('service_role', f, 'EXECUTE'), 'só service_role executa ' || f);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public'
    AND indexname = 'device_tokens_token_ativo_unico'), 'o índice único parcial existe');
  RAISE NOTICE 'OK: troca atômica de dono do token de push';
END $$;

ROLLBACK;
