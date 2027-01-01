-- Passkeys só do servidor (migração 20261124002500, R111, achado A1), pela API
-- de verdade: papel e JWT de cada pessoa (roda como supabase_admin; ver
-- scripts/test-db-local.mjs).
--   dona da passkey (authenticated): não lê, não insere, não altera, não apaga
--     as PRÓPRIAS passkeys pela API (era o furo: token roubado plantava chave);
--   outra conta (authenticated): idem para as da dona;
--   anon: idem;
--   service_role (o servidor): lê e grava o uso; cadastrar e apagar, só pelas funções (20261124003575);
--   nenhuma política sobra na tabela e o RLS segue ligado;
--   passkey_challenges (desafios do cadastro, que só nascem no servidor depois
--   do código do e-mail): nem a dona nem anon leem ou gravam um desafio;
--   teto de 10 por conta no banco (gatilho brizu_passkeys_teto): a 11ª é
--   recusada com 23514, para o servidor também; a outra conta não é afetada;
--   busca da conta por e-mail (brizu_passkey_conta_por_email, login por
--   passkey): anon e authenticated não executam; o servidor acha a conta com
--   o e-mail em outra caixa e com espaços, e recebe NULL para e-mail sem conta,
--   conta SSO e conta apagada.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- roda _sql com o papel e o JWT dados; 'ok:<linhas>' ou '42501' na recusa
CREATE FUNCTION pg_temp.tenta(_papel text, _uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v int;
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', _papel)::text, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
  BEGIN
    EXECUTE _sql;
    GET DIAGNOSTICS v = ROW_COUNT;
    RESET ROLE;
    RETURN 'ok:' || v;
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    RETURN '42501';
  END;
END $f$;

DO $$
DECLARE
  v_dona uuid := gen_random_uuid();
  v_outra uuid := gen_random_uuid();
  v_pk uuid;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-passkey-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_outra]) AS u;
  INSERT INTO public.user_passkeys (user_id, credential_id, public_key, device_name)
  VALUES (v_dona, 'cred-prova-' || v_dona, 'chave-da-dona', 'iPhone da dona')
  RETURNING id INTO v_pk;
  INSERT INTO ids VALUES ('dona', v_dona), ('outra', v_outra), ('pk', v_pk);
END $$;

-- cada papel do navegador, nas quatro operações, sobre a passkey da dona
DO $$
DECLARE
  _quem record;
  _r text;
  _alvo text := quote_literal(pg_temp.id('pk'));
  _dona text := quote_literal(pg_temp.id('dona'));
BEGIN
  FOR _quem IN
    SELECT * FROM (VALUES ('authenticated', pg_temp.id('dona'), 'dona'),
                          ('authenticated', pg_temp.id('outra'), 'outra conta'),
                          ('anon', NULL::uuid, 'anon')) AS t(papel, uid, rotulo)
  LOOP
    _r := pg_temp.tenta(_quem.papel, _quem.uid,
      'SELECT * FROM public.user_passkeys');
    PERFORM pg_temp.confere(_r = '42501', _quem.rotulo || ' leu user_passkeys (' || _r || ')');

    _r := pg_temp.tenta(_quem.papel, _quem.uid,
      format('INSERT INTO public.user_passkeys (user_id, credential_id, public_key) VALUES (%s, %L, %L)',
             _dona, 'cred-plantada-' || _quem.rotulo, 'chave-do-atacante'));
    PERFORM pg_temp.confere(_r = '42501', _quem.rotulo || ' plantou passkey (' || _r || ')');

    _r := pg_temp.tenta(_quem.papel, _quem.uid,
      format('UPDATE public.user_passkeys SET public_key = %L WHERE id = %s', 'chave-do-atacante', _alvo));
    PERFORM pg_temp.confere(_r = '42501', _quem.rotulo || ' trocou a chave (' || _r || ')');

    _r := pg_temp.tenta(_quem.papel, _quem.uid,
      format('DELETE FROM public.user_passkeys WHERE id = %s', _alvo));
    PERFORM pg_temp.confere(_r = '42501', _quem.rotulo || ' apagou passkey (' || _r || ')');
  END LOOP;

  -- nada mudou
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM public.user_passkeys WHERE user_id = pg_temp.id('dona')) = 1
      AND (SELECT public_key FROM public.user_passkeys WHERE id = pg_temp.id('pk')) = 'chave-da-dona',
    'a passkey da dona mudou');
END $$;

-- desafios: o navegador não planta um desafio para pular o código do e-mail
DO $$
DECLARE
  _quem record;
  _r text;
BEGIN
  FOR _quem IN
    SELECT * FROM (VALUES ('authenticated', pg_temp.id('dona'), 'dona'),
                          ('anon', NULL::uuid, 'anon')) AS t(papel, uid, rotulo)
  LOOP
    _r := pg_temp.tenta(_quem.papel, _quem.uid,
      format('INSERT INTO public.passkey_challenges (challenge, user_id, kind) VALUES (%L, %L, %L)',
             'desafio-plantado', pg_temp.id('dona'), 'register'));
    PERFORM pg_temp.confere(_r = '42501', _quem.rotulo || ' plantou desafio (' || _r || ')');
    _r := pg_temp.tenta(_quem.papel, _quem.uid, 'SELECT * FROM public.passkey_challenges');
    PERFORM pg_temp.confere(_r = '42501', _quem.rotulo || ' leu desafios (' || _r || ')');
  END LOOP;
END $$;

-- o servidor (service_role) lê, grava o uso, cadastra e remove. As recusas estão em chave-de-acesso-pede-fator.sql
DO $$
DECLARE
  _r text;
  _alvo text := quote_literal(pg_temp.id('pk'));
BEGIN
  _r := pg_temp.tenta('service_role', NULL,
    format('SELECT * FROM public.user_passkeys WHERE id = %s', _alvo));
  PERFORM pg_temp.confere(_r = 'ok:1', 'service_role não leu (' || _r || ')');
  _r := pg_temp.tenta('service_role', NULL,
    format('UPDATE public.user_passkeys SET last_used_at = now() WHERE id = %s', _alvo));
  PERFORM pg_temp.confere(_r = 'ok:1', 'service_role não alterou (' || _r || ')');
  _r := pg_temp.tenta('service_role', NULL,
    format('SELECT public.brizu_cadastrar_chave(%L, NULL, %L, %L, 0, NULL, NULL)',
           pg_temp.id('outra'), 'cred-servidor-' || pg_temp.id('outra'), 'chave'));
  PERFORM pg_temp.confere(_r = 'ok:1', 'service_role não cadastrou (' || _r || ')');
  _r := pg_temp.tenta('service_role', NULL,
    format('SELECT public.brizu_remover_chave(%L, %s, NULL)', pg_temp.id('outra'),
           (SELECT quote_literal(id) FROM public.user_passkeys WHERE user_id = pg_temp.id('outra'))));
  PERFORM pg_temp.confere(_r = 'ok:1', 'service_role não removeu (' || _r || ')');

  PERFORM pg_temp.confere(
    NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_passkeys'),
    'sobrou política em user_passkeys');
  PERFORM pg_temp.confere(
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.user_passkeys'::regclass),
    'RLS desligado em user_passkeys');
END $$;

-- teto de 10 por conta no banco, valendo para o servidor
DO $$
DECLARE
  _i int;
  _r text;
BEGIN
  -- a dona fica com exatamente 10
  DELETE FROM public.user_passkeys WHERE user_id = pg_temp.id('dona');
  FOR _i IN 1..10 LOOP
    _r := pg_temp.tenta('service_role', NULL,
      format('SELECT public.brizu_cadastrar_chave(%L, NULL, %L, %L, 0, NULL, NULL)',
             pg_temp.id('dona'), 'cred-teto-' || _i || '-' || pg_temp.id('dona'), 'chave'));
    PERFORM pg_temp.confere(_r = 'ok:1', 'service_role não inseriu a ' || _i || 'ª (' || _r || ')');
  END LOOP;
  BEGIN
    SET LOCAL ROLE service_role;
    PERFORM public.brizu_cadastrar_chave(pg_temp.id('dona'), NULL, 'cred-teto-11-' || pg_temp.id('dona'), 'chave', 0, NULL, NULL);
    RESET ROLE;
    RAISE EXCEPTION 'FALHOU: a 11ª passkey entrou';
  EXCEPTION WHEN check_violation THEN
    RESET ROLE;
    PERFORM pg_temp.confere(SQLERRM LIKE 'brizu_passkeys_teto%', 'mensagem do teto: ' || SQLERRM);
  END;
  PERFORM pg_temp.confere(
    (SELECT count(*) FROM public.user_passkeys WHERE user_id = pg_temp.id('dona')) = 10,
    'a dona passou de 10');
  -- a outra conta segue cadastrando
  _r := pg_temp.tenta('service_role', NULL,
    format('SELECT public.brizu_cadastrar_chave(%L, NULL, %L, %L, 0, NULL, NULL)',
           pg_temp.id('outra'), 'cred-outra-2-' || pg_temp.id('outra'), 'chave'));
  PERFORM pg_temp.confere(_r = 'ok:1', 'o teto da dona travou a outra conta (' || _r || ')');
END $$;

-- busca da conta por e-mail: só o servidor executa e só acha conta comum
DO $$
DECLARE
  _r text;
  _id uuid;
  _sso uuid := gen_random_uuid();
  _apagada uuid := gen_random_uuid();
  _email_dona text := 'prova-passkey-' || pg_temp.id('dona') || '@teste.invalid';
BEGIN
  INSERT INTO auth.users (id, email, is_sso_user) VALUES (_sso, 'prova-sso-' || _sso || '@teste.invalid', true);
  INSERT INTO auth.users (id, email, deleted_at)
  VALUES (_apagada, 'prova-apagada-' || _apagada || '@teste.invalid', now());

  _r := pg_temp.tenta('anon', NULL,
    format('SELECT public.brizu_passkey_conta_por_email(%L)', _email_dona));
  PERFORM pg_temp.confere(_r = '42501', 'anon executou a busca por e-mail (' || _r || ')');
  _r := pg_temp.tenta('authenticated', pg_temp.id('outra'),
    format('SELECT public.brizu_passkey_conta_por_email(%L)', _email_dona));
  PERFORM pg_temp.confere(_r = '42501', 'authenticated executou a busca por e-mail (' || _r || ')');

  SET LOCAL ROLE service_role;
  _id := public.brizu_passkey_conta_por_email('  ' || upper(_email_dona) || ' ');
  RESET ROLE;
  PERFORM pg_temp.confere(_id = pg_temp.id('dona'), 'o servidor não achou a dona pelo e-mail');

  SET LOCAL ROLE service_role;
  _id := public.brizu_passkey_conta_por_email('ninguem-' || gen_random_uuid() || '@teste.invalid');
  RESET ROLE;
  PERFORM pg_temp.confere(_id IS NULL, 'e-mail sem conta devolveu um id');

  SET LOCAL ROLE service_role;
  _id := public.brizu_passkey_conta_por_email('prova-sso-' || _sso || '@teste.invalid');
  RESET ROLE;
  PERFORM pg_temp.confere(_id IS NULL, 'conta SSO devolveu um id');

  SET LOCAL ROLE service_role;
  _id := public.brizu_passkey_conta_por_email('prova-apagada-' || _apagada || '@teste.invalid');
  RESET ROLE;
  PERFORM pg_temp.confere(_id IS NULL, 'conta apagada devolveu um id');
  -- a limpeza dos desafios vencidos (início do login) tem índice
  PERFORM pg_temp.confere(
    to_regclass('public.idx_passkey_challenges_expires_at') IS NOT NULL,
    'falta o índice de expires_at dos desafios');
END $$;

ROLLBACK;
