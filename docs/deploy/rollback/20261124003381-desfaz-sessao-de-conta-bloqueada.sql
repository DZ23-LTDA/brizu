-- Rollback da 20261124003381 (conta bloqueada ou excluída não usa o token que já tinha).
-- REABRE a falha: a conta bloqueada volta a entrar com o token já emitido até ele expirar.
-- A função volta a ser a da 20261124002830. O app não muda e não precisa voltar antes; nenhum dado muda.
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
  RETURN EXISTS (
    SELECT 1 FROM auth.sessions s
     WHERE s.id = _sessao::uuid
       AND s.user_id::text = _claims ->> 'sub'
       AND (s.not_after IS NULL OR s.not_after > now())
  );
END;
$fn$;

COMMIT;
