-- CRÍTICO (R64): quem herda um número de telefone não entra na conta de quem administra um estabelecimento.
--
-- O login por código do WhatsApp abre a conta wa_<telefone>@dz23.local sem outra pergunta. A dona, ou alguém da equipe,
-- larga o número; a operadora o entrega a outra pessoa; ela pede o código e assume o estabelecimento.
-- Duas travas, as duas no banco:
--   1. o login por código recusa conta com QUALQUER papel (dona, equipe, ficha de profissional, plataforma), com a conta
--      presa e antes de qualquer mudança nela. Papel gravado durante o login também é visto;
--   2. papel não nasce em conta sem e-mail verdadeiro e confirmado, por nenhum caminho, nem o do servidor: gatilhos em
--      shops.owner_id, shop_members, professionals.user_id e user_roles. O endereço @dz23.local é interno, não recebe
--      e-mail. Vale também o convite do Auth ainda não aberto (a plataforma cria a loja junto com o convite): só quem
--      abre a caixa de e-mail entra nessa conta. É a mesma régua da 20261124002070.
-- E o desarme do cadastro (20261124002130) saía sem apagar sessão, fator e identidade quando a conta não tinha senha.
-- Agora apaga sempre, e apaga também a chave de acesso (passkey), que sobrava nos dois casos. O aviso de senha redefinida
-- continua só para quem tinha senha.
-- Roteiro: item 1.132. Rollback: docs/deploy/rollback/20261124003377-desfaz-papel-so-com-email-verdadeiro.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE FUNCTION private.brizu_conta_tem_papel(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.shops s WHERE s.owner_id = _user_id)
      OR EXISTS (SELECT 1 FROM public.shop_members m WHERE m.user_id = _user_id)
      OR EXISTS (SELECT 1 FROM public.professionals p WHERE p.user_id = _user_id)
      OR EXISTS (SELECT 1 FROM public.user_roles r
                  WHERE r.user_id = _user_id AND r.role::text NOT IN ('user', 'customer'));
$$;
REVOKE ALL ON FUNCTION private.brizu_conta_tem_papel(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a pessoa vem da coluna que o gatilho diz (owner_id ou user_id)
CREATE FUNCTION private.brizu_exigir_email_para_papel()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := (pg_catalog.to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
BEGIN
  -- FOR SHARE: o e-mail não muda e a conta não é excluída até este papel valer
  PERFORM 1
     FROM auth.users u
    WHERE u.id = v_conta
      AND u.deleted_at IS NULL
      AND pg_catalog.btrim(coalesce(u.email, '')) <> ''
      AND u.email !~* '@dz23\.local$'
      AND (u.email_confirmed_at IS NOT NULL
           OR (u.invited_at IS NOT NULL AND coalesce(u.encrypted_password, '') = ''))
      FOR SHARE OF u;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONTA_SEM_EMAIL_CONFIRMADO' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_exigir_email_para_papel() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER shops_05_dona_com_email_inclusao
  BEFORE INSERT ON public.shops
  FOR EACH ROW WHEN (NEW.owner_id IS NOT NULL)
  EXECUTE FUNCTION private.brizu_exigir_email_para_papel('owner_id');
CREATE TRIGGER shops_05_dona_com_email_troca
  BEFORE UPDATE OF owner_id ON public.shops
  FOR EACH ROW WHEN (NEW.owner_id IS NOT NULL AND NEW.owner_id IS DISTINCT FROM OLD.owner_id)
  EXECUTE FUNCTION private.brizu_exigir_email_para_papel('owner_id');
CREATE TRIGGER shop_members_05_com_email
  BEFORE INSERT OR UPDATE OF user_id, role ON public.shop_members
  FOR EACH ROW
  EXECUTE FUNCTION private.brizu_exigir_email_para_papel('user_id');
CREATE TRIGGER professionals_05_com_email_inclusao
  BEFORE INSERT ON public.professionals
  FOR EACH ROW WHEN (NEW.user_id IS NOT NULL)
  EXECUTE FUNCTION private.brizu_exigir_email_para_papel('user_id');
CREATE TRIGGER professionals_05_com_email_troca
  BEFORE UPDATE OF user_id ON public.professionals
  FOR EACH ROW WHEN (NEW.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id)
  EXECUTE FUNCTION private.brizu_exigir_email_para_papel('user_id');
-- user e customer nascem com toda conta e não dão acesso a nada
CREATE TRIGGER user_roles_05_com_email
  BEFORE INSERT OR UPDATE OF user_id, role ON public.user_roles
  FOR EACH ROW WHEN (NEW.role NOT IN ('user'::public.app_role, 'customer'::public.app_role))
  EXECUTE FUNCTION private.brizu_exigir_email_para_papel('user_id');

-- o servidor pergunta depois de conferir o código e antes de tocar na conta. A decisão que vale é a de
-- brizu_confirmar_telefone_whatsapp, com a conta presa
CREATE FUNCTION public.brizu_whatsapp_de_quem_administra(_fone text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users u
                  WHERE u.email = 'wa_' || _fone || '@dz23.local'
                    AND private.brizu_conta_tem_papel(u.id));
$$;
REVOKE ALL ON FUNCTION public.brizu_whatsapp_de_quem_administra(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_whatsapp_de_quem_administra(text) TO service_role;

-- igual à 20261124002870; só a recusa de quem tem papel é nova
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
  -- com a conta presa e antes de qualquer mudança nela: quem ganhou papel no meio do login já aparece aqui
  IF private.brizu_conta_tem_papel(_user_id) THEN
    RETURN 'conta_com_papel';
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
DECLARE
  _tinha_senha boolean;
BEGIN
  UPDATE auth.users SET encrypted_password = '' WHERE id = _user_id AND coalesce(encrypted_password, '') <> '';
  _tinha_senha := FOUND;
  DELETE FROM auth.refresh_tokens WHERE user_id = _user_id::text;
  DELETE FROM auth.sessions WHERE user_id = _user_id;
  DELETE FROM auth.mfa_factors WHERE user_id = _user_id;
  -- a chave de acesso entra sem senha
  DELETE FROM public.user_passkeys WHERE user_id = _user_id;
  DELETE FROM auth.identities WHERE user_id = _user_id AND provider NOT IN ('email', 'phone');
  IF _tinha_senha THEN
    UPDATE private.brizu_cadastro_prova_canal
       SET senha_redefinida_em = now(), aviso_visto_em = NULL
     WHERE user_id = _user_id;
  END IF;
END;
$$;

COMMIT;

NOTIFY pgrst, 'reload schema';
