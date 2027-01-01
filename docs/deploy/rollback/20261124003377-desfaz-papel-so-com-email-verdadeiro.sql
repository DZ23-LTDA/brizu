-- Rollback da 20261124003377 (papel só com e-mail verdadeiro). REABRE a falha: quem herda o número volta a entrar na conta
-- de quem administra um estabelecimento. Só use junto com o login por WhatsApp desligado (OTP_WA_INSTANCE vazia).
-- Volte o app ANTES: o novo chama brizu_whatsapp_de_quem_administra.
-- Volta também o desarme antigo, que deixa sessão, fator e chave de acesso vivos (o ensaio de reversão exige o esquema de antes).
-- Logo depois, rode de novo só o CREATE OR REPLACE de private.brizu_cadastro_desarmar_conta da migração: ele não depende do resto.
-- Fora do banco local só roda com a confirmação, dada por quem conferiu que OTP_WA_INSTANCE está vazia no servidor:
--   PGOPTIONS="-c brizu.login_whatsapp_desligado=sim" psql ... -f este-arquivo
BEGIN;

DO $$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     AND coalesce(current_setting('brizu.login_whatsapp_desligado', true), '') <> 'sim' THEN
    RAISE EXCEPTION 'recusado: esta reversão reabre a falha do número herdado; desligue o login por WhatsApp e confirme com brizu.login_whatsapp_desligado=sim';
  END IF;
END $$;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS shops_05_dona_com_email_inclusao ON public.shops;
DROP TRIGGER IF EXISTS shops_05_dona_com_email_troca ON public.shops;
DROP TRIGGER IF EXISTS shop_members_05_com_email ON public.shop_members;
DROP TRIGGER IF EXISTS professionals_05_com_email_inclusao ON public.professionals;
DROP TRIGGER IF EXISTS professionals_05_com_email_troca ON public.professionals;
DROP TRIGGER IF EXISTS user_roles_05_com_email ON public.user_roles;

CREATE OR REPLACE FUNCTION public.brizu_confirmar_telefone_whatsapp(_user_id uuid, _fone text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _nac text := private.brizu_cadastro_fone_da_conta(_fone);
  _atual text;
  _confirmado timestamptz;
  _origem text;
  _email_confirmado timestamptz;
BEGIN
  -- a conta é a identidade do WhatsApp daquele número, e só ela
  SELECT u.phone, u.phone_confirmed_at, u.email_confirmed_at INTO _atual, _confirmado, _email_confirmado
    FROM auth.users AS u
   WHERE u.id = _user_id AND u.email = 'wa_' || _fone || '@dz23.local'
     AND u.deleted_at IS NULL AND u.is_sso_user IS NOT TRUE
     AND NOT coalesce(u.is_anonymous, false)
     FOR UPDATE OF u;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conta não é a do WhatsApp deste número' USING ERRCODE = '22023';
  END IF;
  -- e-mail nunca confirmado: o login por WhatsApp ainda não usou esta conta, e
  -- outra pessoa pode tê-la registrado. Cai tudo antes de qualquer caminho.
  IF _email_confirmado IS NULL THEN
    PERFORM private.brizu_cadastro_desarmar_conta(_user_id);
  END IF;
  IF _nac IS NULL THEN
    RETURN 'numero_sem_prova';
  END IF;
  -- duas provas do mesmo número ao mesmo tempo esperam uma à outra
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-fone:' || _nac, 0));
  IF EXISTS (SELECT 1 FROM auth.users AS o
              WHERE o.id <> _user_id AND o.phone IN ('55' || _nac, _nac)
                AND o.phone_confirmed_at IS NOT NULL AND o.deleted_at IS NULL) THEN
    RETURN 'numero_de_outra_conta';
  END IF;
  -- quem só segurava o número (sem nunca confirmar) ou o deixou numa conta
  -- excluída o perde para quem provou
  UPDATE auth.users SET phone = NULL, updated_at = now()
   WHERE id <> _user_id AND phone IN ('55' || _nac, _nac)
     AND (phone_confirmed_at IS NULL OR deleted_at IS NOT NULL);
  SELECT p.origem INTO _origem FROM private.brizu_cadastro_prova_canal AS p
   WHERE p.user_id = _user_id AND p.canal = 'phone' AND p.valor = _nac;
  IF _atual IS DISTINCT FROM _fone OR _confirmado IS NULL THEN
    UPDATE auth.users
       SET phone = _fone, phone_confirmed_at = now(), updated_at = now()
     WHERE id = _user_id;
  END IF;
  IF NOT private.brizu_cadastro_provar(_user_id, 'phone', _nac, _origem IS NULL) THEN
    RETURN 'sem_desarme';
  END IF;
  -- quem entra por WhatsApp nunca teve senha sua: sem o aviso de senha apagada
  UPDATE private.brizu_cadastro_prova_canal
     SET origem = coalesce(_origem, 'whatsapp'),
         aviso_visto_em = CASE WHEN _origem IS NULL THEN now() ELSE aviso_visto_em END
   WHERE user_id = _user_id AND canal = 'phone';
  PERFORM private.brizu_cadastro_ligar(_user_id, 'phone', true);
  RETURN 'confirmado';
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_desarmar_conta(_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  UPDATE auth.users SET encrypted_password = '' WHERE id = _user_id AND coalesce(encrypted_password, '') <> '';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  DELETE FROM auth.refresh_tokens WHERE user_id = _user_id::text;
  DELETE FROM auth.sessions WHERE user_id = _user_id;
  DELETE FROM auth.mfa_factors WHERE user_id = _user_id;
  DELETE FROM auth.identities WHERE user_id = _user_id AND provider NOT IN ('email', 'phone');
  UPDATE private.brizu_cadastro_prova_canal
     SET senha_redefinida_em = now(), aviso_visto_em = NULL
   WHERE user_id = _user_id;
END;
$$;

DROP FUNCTION IF EXISTS public.brizu_whatsapp_de_quem_administra(text);
DROP FUNCTION IF EXISTS private.brizu_exigir_email_para_papel();
DROP FUNCTION IF EXISTS private.brizu_conta_tem_papel(uuid);

COMMIT;

NOTIFY pgrst, 'reload schema';
