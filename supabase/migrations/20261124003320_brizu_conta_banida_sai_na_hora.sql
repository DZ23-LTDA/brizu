-- A conta banida sai na hora (R64-A, commit 2).
--
-- O banimento do Supabase Auth só impede entrar e RENOVAR a sessão. A 20261124003381 recusa o token já emitido;
-- a sessão, porém, continuava em auth.sessions, e a conexão do Realtime já aberta, recebendo.
-- public.brizu_encerrar_sessoes(conta) apaga as sessões da conta e as inscrições dela no Realtime, e responde
-- se saiu TUDO. O gatilho da 3085 também tira as inscrições, mas engole a falha (o logout não pode cair por
-- causa do Realtime); aqui quem baniu precisa saber. Só o servidor chama.
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_encerrar_sessoes(_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '2s'
AS $fn$
DECLARE
  _tudo boolean := true;
BEGIN
  -- duas etapas independentes: uma que falhe não impede a outra
  BEGIN
    -- os refresh tokens saem junto (ON DELETE CASCADE do Auth)
    DELETE FROM auth.sessions s WHERE s.user_id = _user_id;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'brizu: sessões da conta ficaram (%)', SQLSTATE;
    _tudo := false;
  END;
  -- pela conta, não pela sessão: chamar de novo tira o que tiver ficado da primeira vez
  IF to_regclass('realtime.subscription') IS NOT NULL THEN
    BEGIN
      DELETE FROM realtime.subscription AS i WHERE i.claims ->> 'sub' = _user_id::text;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'brizu: inscrições do Realtime da conta ficaram (%)', SQLSTATE;
      _tudo := false;
    END;
  END IF;
  RETURN _tudo;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_encerrar_sessoes(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_encerrar_sessoes(uuid) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
