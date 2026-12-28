-- Conta com segundo fator: cadastrar ou remover chave de acesso pede a conferência da sessão (item 1.304, R64).
--
-- Antes: o servidor pedia login recente e o código do e-mail, mas não o segundo fator. Uma sessão tomada logo depois da entrada, com a caixa
-- de e-mail junto, cadastrava uma chave, e a chave entra sozinha para sempre, já contando como os dois fatores.
-- Agora: a sessão tem de ter provado o segundo fator há até 15 minutos, e nunca é a do suporte. A regra é a da 20261124003572, na mesma função.
-- Conta sem segundo fator não muda: continua valendo o login recente e o código do e-mail.
--
-- As duas funções abaixo são a única porta: o servidor perde o INSERT, o DELETE e a troca da chave na tabela.
-- Volte com docs/deploy/rollback/20261124003575-desfaz-chave-de-acesso-pede-segundo-fator.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regprocedure('private.brizu_sessao_provou_o_fator(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'aplique antes a 20261124003572 (credencial pede segundo fator)';
  END IF;
END $$;

CREATE FUNCTION public.brizu_chave_pede_fator(_user_id uuid, _sessao uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.brizu_segundo_fator_da_conta(_user_id) <> 'nenhum' AND NOT private.brizu_sessao_provou_o_fator(_user_id, _sessao);
$$;
COMMENT ON FUNCTION public.brizu_chave_pede_fator(uuid, uuid) IS
  'Brizu 3575: esta sessão ainda tem de provar o segundo fator para mexer nas chaves de acesso. Só o servidor.';

CREATE FUNCTION public.brizu_cadastrar_chave(
  _user_id uuid, _sessao uuid, _credencial text, _chave_publica text, _contador bigint, _transportes text[], _nome text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF public.brizu_chave_pede_fator(_user_id, _sessao) THEN RETURN 'confirmar'; END IF;
  -- resgate, suporte aberto, aparelho a confirmar e o teto de 10 são dos gatilhos da tabela
  INSERT INTO public.user_passkeys (user_id, credential_id, public_key, counter, transports, device_name)
  VALUES (_user_id, _credencial, _chave_publica, _contador, _transportes, _nome);
  RETURN 'cadastrada';
END;
$$;
COMMENT ON FUNCTION public.brizu_cadastrar_chave(uuid, uuid, text, text, bigint, text[], text) IS
  'Brizu 3575: grava a chave de acesso que o servidor já conferiu. Devolve cadastrada ou confirmar (falta o segundo fator).';

-- a sessão entra na assinatura: a antiga, sem ela, não pode sobrar
DROP FUNCTION public.brizu_remover_chave(uuid, uuid);
CREATE FUNCTION public.brizu_remover_chave(_user_id uuid, _chave uuid, _sessao uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  u auth.users%ROWTYPE;
  v_email_certo boolean;
BEGIN
  IF public.brizu_chave_pede_fator(_user_id, _sessao) THEN RETURN 'confirmar'; END IF;
  SELECT * INTO u FROM auth.users a WHERE a.id = _user_id FOR UPDATE OF a;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.user_passkeys k WHERE k.id = _chave AND k.user_id = _user_id) THEN
    RETURN 'nao_encontrada';
  END IF;
  -- com o suporte aberto ou um resgate em andamento, quem recusa é o gatilho da tabela, no DELETE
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
COMMENT ON FUNCTION public.brizu_remover_chave(uuid, uuid, uuid) IS
  'Brizu 3575: remove uma chave de acesso. Devolve removida, nao_encontrada, ultimo_meio ou confirmar (falta o segundo fator).';

-- o servidor ainda lê as chaves e grava o uso de cada entrada
REVOKE INSERT, UPDATE, DELETE ON TABLE public.user_passkeys FROM service_role;
GRANT UPDATE (counter, last_used_at) ON TABLE public.user_passkeys TO service_role;
COMMENT ON TABLE public.user_passkeys IS
  'Chaves de acesso (WebAuthn) das contas. Só o servidor lê. Cadastrar e remover, só por brizu_cadastrar_chave e brizu_remover_chave (20261124003575).';

REVOKE ALL ON FUNCTION public.brizu_chave_pede_fator(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_cadastrar_chave(uuid, uuid, text, text, bigint, text[], text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_remover_chave(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_chave_pede_fator(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cadastrar_chave(uuid, uuid, text, text, bigint, text[], text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_remover_chave(uuid, uuid, uuid) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
