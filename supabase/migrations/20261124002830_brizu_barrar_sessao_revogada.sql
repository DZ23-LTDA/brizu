-- R18: access token de sessão apagada deixa de valer.
--
-- Apagar a sessão (desarme do pré-sequestro, sair, "sair de todos") tira o
-- refresh, mas o access token já emitido seguia aceito até expirar, porque quem
-- o recebe só confere a assinatura. Aqui:
--   brizu_sessao_viva(): a sessão do token ainda existe? O servidor do app chama
--     em toda função autenticada, então vale mesmo sem o gancho abaixo.
--   brizu_barrar_sessao_revogada(): gancho pre-request do PostgREST, para quem
--     usa o token direto na API. 401 (PT401) sem sessão.
-- Todo token COM session_id é consultado, menos anon e service_role, que passam
-- sem ler nada. Storage e Realtime não passam pelo gancho
-- (janela do JWT, 600 s em produção).
--
-- Se o banco não deixar gravar o gancho no papel authenticator, a migração avisa
-- e segue: ver o roteiro de deploy, 1.16.
-- Rollback: docs/deploy/rollback/20261124002830-desfaz-barrar-sessao-revogada.sql.

BEGIN;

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

CREATE OR REPLACE FUNCTION public.brizu_barrar_sessao_revogada()
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF NOT public.brizu_sessao_viva() THEN
    RAISE SQLSTATE 'PT401' USING MESSAGE = 'sessao_encerrada';
  END IF;
END;
$fn$;

-- o PostgREST roda o gancho já no papel do pedido: os três precisam executar
REVOKE ALL ON FUNCTION public.brizu_sessao_viva() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sessao_viva() TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_barrar_sessao_revogada() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_barrar_sessao_revogada() TO anon, authenticated, service_role;

DO $gancho$
BEGIN
  ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.brizu_barrar_sessao_revogada';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE WARNING 'brizu: sem permissão para ligar o gancho pre-request no authenticator; a API direta NÃO barra sessão apagada (roteiro de deploy, 1.16)';
END $gancho$;

COMMIT;

NOTIFY pgrst, 'reload config';
NOTIFY pgrst, 'reload schema';
