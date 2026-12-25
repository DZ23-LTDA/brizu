-- R18 (20261124002830): token de sessão apagada é barrado; sessão viva, anon e
-- service_role passam. Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco
-- local/de teste.
BEGIN;

CREATE TEMP TABLE r18 (chave text PRIMARY KEY, id uuid DEFAULT gen_random_uuid());
INSERT INTO r18 (chave) VALUES ('pessoa'), ('outra'), ('viva'), ('vencida');
GRANT SELECT ON r18 TO anon, authenticated, service_role;
INSERT INTO auth.users (id, instance_id, aud, role, email)
SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       chave || '.r18@prova.invalid'
  FROM r18 WHERE chave IN ('pessoa', 'outra');
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, not_after)
SELECT s.id, p.id, now(), now(), CASE s.chave WHEN 'vencida' THEN now() - interval '1 second' END
  FROM r18 s, r18 p WHERE s.chave IN ('viva', 'vencida') AND p.chave = 'pessoa';

CREATE FUNCTION pg_temp.id(_c text) RETURNS uuid LANGUAGE sql AS
  'SELECT id FROM r18 WHERE chave = _c';
GRANT EXECUTE ON FUNCTION pg_temp.id(text) TO anon, authenticated, service_role;

-- aplica os claims como o PostgREST faz e chama o gancho no papel do pedido
CREATE FUNCTION pg_temp.pedido(_papel text, _claims jsonb) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE _r text := 'passou';
BEGIN
  PERFORM set_config('request.jwt.claims', _claims::text, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
  BEGIN
    PERFORM public.brizu_barrar_sessao_revogada();
  EXCEPTION WHEN SQLSTATE 'PT401' THEN
    _r := 'barrado';
  END;
  RESET ROLE;
  RETURN _r;
END $f$;

CREATE FUNCTION pg_temp.confere(_nome text, _papel text, _claims jsonb, _quer text)
RETURNS void LANGUAGE plpgsql AS $f$
DECLARE _r text := pg_temp.pedido(_papel, _claims);
BEGIN
  IF _r IS DISTINCT FROM _quer THEN
    RAISE EXCEPTION 'FALHOU: % deveria ter %, teve %', _nome, _quer, _r;
  END IF;
END $f$;

CREATE FUNCTION pg_temp.claims(_sessao text, _sub uuid) RETURNS jsonb LANGUAGE sql AS
  $f$ SELECT jsonb_build_object('role', 'authenticated', 'sub', _sub, 'session_id', _sessao) $f$;

DO $$
DECLARE
  p uuid := pg_temp.id('pessoa');
  viva text := pg_temp.id('viva')::text;
BEGIN
  PERFORM pg_temp.confere('sessão viva', 'authenticated', pg_temp.claims(viva, p), 'passou');
  PERFORM pg_temp.confere('sessão que não existe', 'authenticated',
    pg_temp.claims(gen_random_uuid()::text, p), 'barrado');
  PERFORM pg_temp.confere('sessão de outra pessoa', 'authenticated',
    pg_temp.claims(viva, pg_temp.id('outra')), 'barrado');
  PERFORM pg_temp.confere('sessão vencida (not_after)', 'authenticated',
    pg_temp.claims(pg_temp.id('vencida')::text, p), 'barrado');
  PERFORM pg_temp.confere('session_id que não é uuid', 'authenticated',
    pg_temp.claims('x', p), 'barrado');
  PERFORM pg_temp.confere('outro papel com sessão apagada', 'authenticated',
    jsonb_build_object('role', 'papel_novo', 'sub', p, 'session_id', gen_random_uuid()), 'barrado');
  PERFORM pg_temp.confere('token sem session_id', 'authenticated',
    jsonb_build_object('role', 'authenticated', 'sub', p), 'passou');
  PERFORM pg_temp.confere('visitante', 'anon', jsonb_build_object('role', 'anon'), 'passou');
  PERFORM pg_temp.confere('servidor', 'service_role',
    jsonb_build_object('role', 'service_role'), 'passou');

  -- banir (R64-A, 20261124003320): o encerramento apaga só as sessões da conta, pelo servidor. O token da
  -- conta bloqueada está em sessao-de-conta-bloqueada.sql
  BEGIN
    INSERT INTO auth.sessions (id, user_id, created_at, updated_at)
    VALUES (gen_random_uuid(), pg_temp.id('outra'), now(), now());
    SET LOCAL ROLE service_role;
    IF public.brizu_encerrar_sessoes(p) IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: deveria responder que saiu tudo'; END IF;
    RESET ROLE;
    IF EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id = p) THEN RAISE EXCEPTION 'FALHOU: ficou sessão da conta'; END IF;
    PERFORM pg_temp.confere('depois de encerrar', 'authenticated', pg_temp.claims(viva, p), 'barrado');
    IF NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id = pg_temp.id('outra')) THEN
      RAISE EXCEPTION 'FALHOU: encerrou a sessão de outra pessoa';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZM001';
  EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL; -- desfaz só este bloco
  END;
  IF has_function_privilege('anon', 'public.brizu_encerrar_sessoes(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_encerrar_sessoes(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: o navegador não pode encerrar sessão dos outros';
  END IF;

  -- apagou a sessão (sair ou desarme): o mesmo token deixa de passar
  DELETE FROM auth.sessions WHERE id = viva::uuid;
  PERFORM pg_temp.confere('depois de apagar a sessão', 'authenticated',
    pg_temp.claims(viva, p), 'barrado');
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
                  WHERE r.rolname = 'authenticator'
                    AND 'pgrst.db_pre_request=public.brizu_barrar_sessao_revogada' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'FALHOU: o gancho não está ligado no authenticator';
  END IF;
  RAISE NOTICE 'OK: sessão revogada barrada; viva, anon e service_role passam';
END $$;

ROLLBACK;
