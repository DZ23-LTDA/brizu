-- R48 (G0 L3 aprovado pelo orquestrador, 2026-12-17): o código do WhatsApp é
-- prova de posse do número. O login por WhatsApp passa a gravar o telefone como
-- confirmado, com prova de origem 'whatsapp', e a ligar a ficha da loja com o
-- mesmo número, como o SMS faz.
--   * Só a conta wa_<telefone>@dz23.local, só pelo servidor (service_role), e
--     ANTES de a sessão existir: na 1ª prova a conta é desarmada (senha,
--     sessões, MFA), porque outra pessoa pode tê-la registrado antes.
--   * Número preso em conta NÃO confirmada é liberado; número confirmado em
--     OUTRA conta não é tomado.
--   * Decisão do orquestrador (número reciclado; a dona pode mudar): ficha sem
--     atividade há mais de 12 meses não liga sozinha a prova por WhatsApp.
--     Atividade = ficha criada, atendimento concluído ou comanda fechada.
BEGIN;

ALTER TABLE private.brizu_cadastro_prova_canal
  ADD COLUMN IF NOT EXISTS origem text NOT NULL DEFAULT 'auth';
ALTER TABLE private.brizu_cadastro_prova_canal
  DROP CONSTRAINT IF EXISTS brizu_cadastro_prova_canal_origem_check;
ALTER TABLE private.brizu_cadastro_prova_canal
  ADD CONSTRAINT brizu_cadastro_prova_canal_origem_check CHECK (origem IN ('auth', 'whatsapp'));

-- a ficha pode ser ligada automaticamente a esta conta? (só restringe a prova
-- por WhatsApp; ficha que está sendo criada agora ainda não está na tabela)
CREATE OR REPLACE FUNCTION private.brizu_ficha_liga_sozinha(_client uuid, _uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal AS p
                      WHERE p.user_id = _uid AND p.canal = 'phone' AND p.origem = 'whatsapp')
      OR NOT EXISTS (SELECT 1 FROM public.clients AS c WHERE c.id = _client)
      OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                  WHERE f.client_id = _client AND f.criado_em > now() - interval '12 months')
      OR EXISTS (SELECT 1 FROM public.appointments AS a
                  WHERE a.client_id = _client AND a.status = 'completed'
                    AND a.starts_at > now() - interval '12 months')
      OR EXISTS (SELECT 1 FROM public.comandas AS k
                  WHERE k.client_id = _client AND k.status = 'closed'
                    AND k.closed_at > now() - interval '12 months')
$$;
ALTER FUNCTION private.brizu_ficha_liga_sozinha(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_liga_sozinha(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- a prova pelo Auth regrava a origem (igual à 20261124002130, só isso muda)
CREATE OR REPLACE FUNCTION private.brizu_cadastro_registrar_prova(_user_id uuid, _canal text, _valor text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF _valor IS NULL OR _canal NOT IN ('email', 'phone') THEN
    RETURN;
  END IF;
  INSERT INTO private.brizu_cadastro_prova_canal AS p (user_id, canal, valor, provado_em)
  VALUES (_user_id, _canal, _valor, now())
  ON CONFLICT (user_id, canal) DO UPDATE SET valor = EXCLUDED.valor, provado_em = EXCLUDED.provado_em,
    origem = 'auth';
  -- a prova nova supera a marca "requer prova nova" (e a desistência por
  -- falhas) do mesmo canal: a ligação que vem em seguida decide de novo
  DELETE FROM private.brizu_cadastro_ligacao_pendente
   WHERE user_id = _user_id AND canal = _canal AND desistiu_em IS NOT NULL;
END;
$$;

-- as duas ligações por telefone respeitam a ficha parada (iguais à
-- 20261124002440, só a condição nova muda)
CREATE OR REPLACE FUNCTION private.brizu_cadastro_ligar_canal(_user_id uuid, _canal text, _ate timestamptz DEFAULT NULL)
RETURNS TABLE(ligados integer, lojas_ambiguas integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _email text;
  _fone text;
  _n integer;
  _amb integer;
BEGIN
  IF _canal IS NULL OR _canal NOT IN ('email', 'phone') THEN
    RAISE EXCEPTION 'canal de ligação inválido: %', _canal USING ERRCODE = '22023';
  END IF;
  -- a mesma trava consultiva de public.link_clients_to_auth_user; o valor do
  -- canal é lido DEPOIS dela (uma troca concorrente já terminou)
  PERFORM pg_advisory_xact_lock(hashtextextended('dz23-client-link:' || _user_id::text, 0));
  SELECT CASE WHEN _canal = 'email' AND u.email_confirmed_at IS NOT NULL
              THEN nullif(lower(btrim(u.email)), '') END,
         CASE WHEN _canal = 'phone' AND u.phone_confirmed_at IS NOT NULL
              THEN private.brizu_cadastro_fone_da_conta(u.phone) END
    INTO _email, _fone
    FROM auth.users AS u
   -- conta de SSO corporativo nunca é alvo (a guarda de cada caminho repete)
   WHERE u.id = _user_id AND u.is_sso_user IS NOT TRUE;
  IF _email IS NULL AND _fone IS NULL THEN
    RETURN QUERY SELECT 0, 0; RETURN;
  END IF;

  SELECT count(*) INTO _amb FROM (
    SELECT c.shop_id
      FROM public.clients AS c
     WHERE c.auth_user_id IS NULL
       AND (c.user_id IS NULL OR c.user_id = _user_id)
       -- o corte pelo carimbo do banco (o created_at da ficha é de quem a cria)
       AND (_ate IS NULL OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                                     WHERE f.client_id = c.id AND f.criado_em <= _ate))
       AND ((_email IS NOT NULL AND lower(btrim(c.email)) = _email)
         OR (_fone IS NOT NULL AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))
       AND NOT EXISTS (
         SELECT 1 FROM public.clients AS ja
          WHERE ja.shop_id = c.shop_id AND ja.auth_user_id = _user_id)
       -- identidade em conflito: um canal da ficha pertence a OUTRA conta
       -- confirmada (com ou sem senha, inclusive SSO); essa ficha não liga por aqui
       AND NOT EXISTS (
         SELECT 1 FROM auth.users AS o
          WHERE o.id <> _user_id AND o.deleted_at IS NULL
            AND ((private.brizu_cadastro_fone_nacional(c.phone) IS NOT NULL
                  AND o.phone = '55' || private.brizu_cadastro_fone_nacional(c.phone)
                  AND o.phone_confirmed_at IS NOT NULL)
              OR (nullif(lower(btrim(c.email)), '') IS NOT NULL
                  AND o.email = lower(btrim(c.email))
                  AND o.email_confirmed_at IS NOT NULL)))
     GROUP BY c.shop_id
    HAVING count(*) > 1
  ) AS ambiguas;
  WITH candidatos AS (
    SELECT c.id, count(*) OVER (PARTITION BY c.shop_id) AS na_loja
      FROM public.clients AS c
     WHERE c.auth_user_id IS NULL
       AND (c.user_id IS NULL OR c.user_id = _user_id)
       AND (_ate IS NULL OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                                     WHERE f.client_id = c.id AND f.criado_em <= _ate))
       AND ((_email IS NOT NULL AND lower(btrim(c.email)) = _email)
         OR (_fone IS NOT NULL AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))
       AND NOT EXISTS (
         SELECT 1 FROM public.clients AS ja
          WHERE ja.shop_id = c.shop_id AND ja.auth_user_id = _user_id)
       -- identidade em conflito: um canal da ficha pertence a OUTRA conta
       -- confirmada (com ou sem senha); essa ficha não liga por aqui
       AND NOT EXISTS (
         SELECT 1 FROM auth.users AS o
          WHERE o.id <> _user_id AND o.deleted_at IS NULL
            AND ((private.brizu_cadastro_fone_nacional(c.phone) IS NOT NULL
                  AND o.phone = '55' || private.brizu_cadastro_fone_nacional(c.phone)
                  AND o.phone_confirmed_at IS NOT NULL)
              OR (nullif(lower(btrim(c.email)), '') IS NOT NULL
                  AND o.email = lower(btrim(c.email))
                  AND o.email_confirmed_at IS NOT NULL)))
  )
  UPDATE public.clients AS c
     SET auth_user_id = _user_id, updated_at = now()
    FROM candidatos AS k
   WHERE k.id = c.id AND k.na_loja = 1
     -- ficha parada não liga sozinha a prova por WhatsApp (20261124002870)
     AND (_fone IS NULL OR private.brizu_ficha_liga_sozinha(c.id, _user_id))
     AND c.auth_user_id IS NULL
     AND (c.user_id IS NULL OR c.user_id = _user_id);
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN QUERY SELECT _n, _amb;
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_ficha_decidir(
  _shop uuid, _ficha uuid, _ficha_user uuid, _uid uuid, _canal text, _email text, _fone text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  -- a MESMA ordem de travas da ligação e da confirmação do Auth: primeiro a
  -- linha da conta (FOR SHARE: uma senha, troca ou exclusão concorrente espera
  -- o fim desta transação), depois a consultiva da conta
  PERFORM 1 FROM auth.users AS u WHERE u.id = _uid FOR SHARE OF u;
  PERFORM pg_advisory_xact_lock(hashtextextended('dz23-client-link:' || _uid::text, 0));
  -- depois das travas, a conta é conferida DE NOVO: só liga com evidência de
  -- posse do valor ATUAL do canal — prova de envio gravada (código/link enviado
  -- e confirmado, com o envio antes da confirmação) ou, no e-mail, OAuth da
  -- lista sem senha. Carimbo de envio sozinho (por exemplo um reenvio depois
  -- de uma confirmação automática) não basta
  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS u
     WHERE u.id = _uid
       AND u.deleted_at IS NULL AND NOT coalesce(u.is_anonymous, false) AND u.is_sso_user IS NOT TRUE
       AND ((_canal = 'email' AND u.email_confirmed_at IS NOT NULL AND u.email = _email
             AND ((private.brizu_cadastro_oauth_confiavel(u.raw_app_meta_data)
                   AND coalesce(u.encrypted_password, '') = '')
                  OR private.brizu_cadastro_tem_prova(u.id, 'email', _email)))
         OR (_canal = 'phone' AND u.phone_confirmed_at IS NOT NULL
             AND private.brizu_cadastro_fone_da_conta(u.phone) = _fone
             AND private.brizu_cadastro_tem_prova(u.id, 'phone', _fone)))
  ) THEN
    RETURN 'conta mudou';
  END IF;
  -- pendência desistida (requer prova nova / 50 falhas) não liga por aqui
  IF EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
              WHERE p.user_id = _uid AND p.canal = _canal AND p.desistiu_em IS NOT NULL) THEN
    RETURN 'desistida';
  END IF;
  IF _ficha_user IS NOT NULL AND _ficha_user IS DISTINCT FROM _uid THEN
    RETURN 'ficha de outra pessoa';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clients AS ja
              WHERE ja.shop_id = _shop AND ja.auth_user_id = _uid) THEN
    RETURN 'conta já tem ficha na loja';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clients AS c
              WHERE c.shop_id = _shop AND c.id IS DISTINCT FROM _ficha
                AND c.auth_user_id IS NULL
                AND (c.user_id IS NULL OR c.user_id = _uid)
                AND ((_canal = 'email' AND lower(btrim(c.email)) = _email)
                  OR (_canal = 'phone' AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))) THEN
    INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, tentativas, ultimo_erro, valor)
    VALUES (_uid, _canal, 0, 'ambiguo: 1 loja(s) com mais de um cliente compatível',
            CASE WHEN _canal = 'email' THEN _email ELSE _fone END)
    ON CONFLICT (user_id, canal) DO UPDATE
      SET tentativas = 0, ultimo_erro = EXCLUDED.ultimo_erro, atualizado_em = now(),
          valor = coalesce(p.valor, EXCLUDED.valor);
    RETURN 'ambiguo';
  END IF;
  IF _canal = 'phone' AND NOT private.brizu_ficha_liga_sozinha(_ficha, _uid) THEN
    RETURN 'ficha parada';
  END IF;
  RETURN 'liga';
END;
$$;

-- chamada pelo servidor DEPOIS de conferir o código e ANTES de emitir a sessão.
-- Devolve 'confirmado', 'numero_de_outra_conta', 'numero_sem_prova' (fora do
-- Brasil: entra, sem prova) ou 'sem_desarme' (falha fechada: nada ligado).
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
ALTER FUNCTION public.brizu_confirmar_telefone_whatsapp(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_confirmar_telefone_whatsapp(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_telefone_whatsapp(uuid, text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
