-- Desfaz a 20261124003575: cadastrar e remover chave de acesso voltam a pedir só o login recente e o código do e-mail, mesmo em conta com
-- segundo fator. Volte o aplicativo antes: o novo chama brizu_cadastrar_chave e brizu_remover_chave com a sessão. Nenhuma chave muda.
-- Antes da volta da 20261124003572.
BEGIN;

SET LOCAL lock_timeout = '10s';

REVOKE UPDATE (counter, last_used_at) ON TABLE public.user_passkeys FROM service_role;
GRANT INSERT, UPDATE, DELETE ON TABLE public.user_passkeys TO service_role;
COMMENT ON TABLE public.user_passkeys IS
  'Passkeys (WebAuthn) das contas. Só o servidor (service_role) lê e grava: o navegador não tem grant nem política (R111, 20261124002500).';

DROP FUNCTION IF EXISTS public.brizu_cadastrar_chave(uuid, uuid, text, text, bigint, text[], text);
DROP FUNCTION IF EXISTS public.brizu_remover_chave(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.brizu_chave_pede_fator(uuid, uuid);

CREATE FUNCTION public.brizu_remover_chave(_user_id uuid, _chave uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  u auth.users%ROWTYPE;
  v_email_certo boolean;
BEGIN
  SELECT * INTO u FROM auth.users a WHERE a.id = _user_id FOR UPDATE OF a;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.user_passkeys k WHERE k.id = _chave AND k.user_id = _user_id) THEN
    RETURN 'nao_encontrada';
  END IF;
  v_email_certo := u.email_confirmed_at IS NOT NULL AND coalesce(u.email, '') <> '' AND u.email !~* '@dz23[.]local$';
  IF NOT (
    EXISTS (SELECT 1 FROM public.user_passkeys k WHERE k.user_id = _user_id AND k.id <> _chave)
    OR (v_email_certo AND coalesce(u.encrypted_password, '') <> '')
    OR (v_email_certo AND EXISTS (SELECT 1 FROM auth.identities i
                                   WHERE i.user_id = _user_id AND i.provider IN ('google', 'apple')))
    -- quem administra estabelecimento não entra pelo código do WhatsApp (20261124003377)
    OR (u.phone_confirmed_at IS NOT NULL AND coalesce(u.phone, '') <> '' AND NOT private.brizu_conta_tem_papel(_user_id))
  ) THEN
    RETURN 'ultimo_meio';
  END IF;
  DELETE FROM public.user_passkeys k WHERE k.id = _chave AND k.user_id = _user_id;
  RETURN 'removida';
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_remover_chave(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_remover_chave(uuid, uuid) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
