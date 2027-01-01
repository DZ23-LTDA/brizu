-- R64: conta bloqueada ou excluída deixa de entrar com o token que já tinha.
--
-- Bloquear uma conta (auth.users.banned_until) impede renovar o token, mas não apaga a
-- sessão. brizu_sessao_viva() (20261124002830) só perguntava se a sessão existe, então o
-- access token já emitido seguia aceito até expirar na API, no Storage, no Realtime e, com
-- chave assimétrica no Auth, também nas funções do servidor.
--
-- Aqui a mesma consulta lê a dona da sessão pela chave primária: bloqueio vigente ou conta
-- excluída = sessão que não vale. Bloqueio vencido ou retirado volta a valer sozinho, sem
-- novo login. Quem chama não muda: o gancho do PostgREST (2830), as políticas do Storage
-- (3080), o gatilho da inscrição no Realtime (3085) e o servidor.
--
-- anon, service_role e token sem session_id seguem iguais. Erro na leitura continua sendo
-- erro (o pedido falha), nunca "pode entrar".
--
-- Limite: a inscrição do Realtime aberta ANTES do bloqueio segue recebendo até o token
-- expirar (600 s em produção, roteiro 0.6), quando o Realtime fecha o canal.
-- Rollback: docs/deploy/rollback/20261124003381-desfaz-sessao-de-conta-bloqueada.sql.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_sessao_viva()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  _claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  _sessao text := _claims ->> 'session_id';
BEGIN
  -- só anon e service_role passam sem consulta: papel novo com session_id é
  -- conferido como authenticated
  IF _claims IS NULL OR _claims ->> 'role' IN ('anon', 'service_role') OR _sessao IS NULL THEN
    RETURN true;
  END IF;
  -- claim que não é uuid não é de sessão nenhuma
  IF _sessao !~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;
  -- uma leitura só: a sessão e a dona dela, as duas pela chave primária
  RETURN EXISTS (
    SELECT 1
      FROM auth.sessions s
      JOIN auth.users u ON u.id = s.user_id
     WHERE s.id = _sessao::uuid
       AND s.user_id::text = _claims ->> 'sub'
       AND (s.not_after IS NULL OR s.not_after > now())
       AND (u.banned_until IS NULL OR u.banned_until <= now())
       AND u.deleted_at IS NULL
  );
END;
$fn$;

-- a função passa a ler auth.users: sem esse direito (ou barrada pela RLS), toda chamada
-- logada pararia. Confere antes de confirmar, e a migração inteira volta atrás
DO $$
DECLARE
  f constant regprocedure := 'public.brizu_sessao_viva()'::regprocedure;
  _antes text := current_setting('request.jwt.claims', true);
  v_dono oid;
  v_direitos boolean;
BEGIN
  SELECT p.proowner INTO v_dono FROM pg_proc p
   WHERE p.oid = f AND p.prosecdef
     AND p.proconfig = ARRAY['search_path=pg_catalog, public, pg_temp'];
  IF v_dono IS NULL THEN
    RAISE EXCEPTION 'brizu_sessao_viva sem SECURITY DEFINER ou com outro search_path';
  END IF;

  SELECT bool_and(has_column_privilege(v_dono, c.oid, coluna, 'SELECT')
                  AND (NOT c.relrowsecurity OR r.rolsuper OR r.rolbypassrls
                       OR (c.relowner = r.oid AND NOT c.relforcerowsecurity)))
    INTO v_direitos
    FROM (VALUES ('auth.sessions', 'id'), ('auth.sessions', 'user_id'), ('auth.sessions', 'not_after'),
                 ('auth.users', 'id'), ('auth.users', 'banned_until'), ('auth.users', 'deleted_at')) l (tabela, coluna)
    JOIN pg_class c ON c.oid = l.tabela::regclass
    JOIN pg_roles r ON r.oid = v_dono;
  IF v_direitos IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'a dona de brizu_sessao_viva não lê auth.sessions ou auth.users';
  END IF;

  IF NOT (has_function_privilege('anon', f, 'EXECUTE')
          AND has_function_privilege('authenticated', f, 'EXECUTE')
          AND has_function_privilege('service_role', f, 'EXECUTE')) THEN
    RAISE EXCEPTION 'permissões erradas em brizu_sessao_viva';
  END IF;

  -- roda a consulta de verdade: sessão que não existe não vale
  PERFORM set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid())::text, true);
  IF public.brizu_sessao_viva() IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'brizu_sessao_viva aceitou uma sessão que não existe';
  END IF;
  PERFORM set_config('request.jwt.claims', coalesce(_antes, ''), true);
END $$;

COMMIT;
