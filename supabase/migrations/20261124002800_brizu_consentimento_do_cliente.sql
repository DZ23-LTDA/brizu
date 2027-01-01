-- =============================================================================
-- F27-8: o PRÓPRIO cliente dá e tira o consentimento de marketing (LGPD).
--
-- Antes: nenhum caminho do produto gravava 'accepted' (a campanha enfileirava
-- ninguém) e a política "client_consents: staff write" deixava qualquer membro
-- da equipe inserir aceite pela API, inclusive por cima de uma recusa.
--
-- 1) client_consents.origem (app, link ou equipe) e texto_apresentado: o texto
--    exato que a pessoa aceitou fica na própria linha, que é imutável. Versão
--    nova do texto não apaga a prova das anteriores;
-- 2) a equipe deixa de escrever direto na tabela (só lê). A recusa pedida no
--    balcão continua por brizu_nao_chamar_mais, que só recusa;
-- 3) o texto do aceite, com versão, num lugar só (TEXTO PROPOSTO, PENDENTE DA
--    DONA). Mudar o texto exige versão nova;
--    Aceitar exige o telefone da ficha confirmado por código na conta; recusar
--    nunca é barrado;
-- 4) brizu_meus_consentimentos e brizu_definir_meu_consentimento: só as fichas
--    ligadas à própria conta (auth_user_id). Cada mudança é uma linha nova (a tabela é imutável):
--    quem, quando, de onde e qual versão.
--
-- Rollback: docs/deploy/rollback/20261124002800-desfaz-consentimento-do-cliente.sql
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '15s';

ALTER TABLE public.client_consents
  ADD COLUMN IF NOT EXISTS origem text
    CONSTRAINT client_consents_origem_check CHECK (origem IN ('app', 'link', 'equipe')),
  ADD COLUMN IF NOT EXISTS texto_apresentado text;

COMMENT ON COLUMN public.client_consents.origem IS
  'De onde veio a decisão (F27-8). NULL: registro anterior à 2800.';
COMMENT ON COLUMN public.client_consents.texto_apresentado IS
  'Texto exato do aceite, como mostrado à pessoa (F27-8). NULL em recusas e em registros anteriores.';

DROP POLICY IF EXISTS "client_consents: staff write" ON public.client_consents;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.client_consents FROM anon, authenticated;

-- TEXTO PROPOSTO, PENDENTE DA DONA. O único lugar do texto: a tela mostra o que
-- vem daqui e o registro guarda a versão.
CREATE OR REPLACE FUNCTION private.brizu_texto_do_aceite_de_marketing(
  OUT versao text, OUT modelo text
)
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT '1'::text,
         'Quero receber ofertas e novidades de {loja} pelo WhatsApp. '
         'Posso desligar quando quiser, no meu Perfil.'::text;
$$;

REVOKE ALL ON FUNCTION private.brizu_texto_do_aceite_de_marketing()
  FROM PUBLIC, anon, authenticated, service_role;

-- o que a campanha e a tela leem. Mudar a versão do texto é decidir que o
-- aceite antigo não serve mais; correção sem efeito no sentido mantém a versão
CREATE OR REPLACE FUNCTION private.dz23_has_active_marketing_consent(_shop_id uuid, _client_id uuid, _at timestamp with time zone DEFAULT transaction_timestamp()) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT COALESCE((
    SELECT consent.status = 'accepted'
       AND consent.revoked_at IS NULL
       AND consent.accepted_at IS NOT NULL
       AND consent.accepted_at <= _at
       AND (consent.expires_at IS NULL OR consent.expires_at > _at)
       -- só vale o aceite dado pelo PRÓPRIO cliente, no texto em vigor. Registro
       -- sem origem (anterior à 2800) só podia vir da equipe: nenhum caminho do
       -- produto gravava aceite
       AND consent.origem IN ('app', 'link')
       AND consent.document_version =
           (SELECT t.versao FROM private.brizu_texto_do_aceite_de_marketing() t)
       -- conferido NA HORA DO ENVIO: quem aceitou ainda é a conta da ficha, ela
       -- existe (não excluída nem anônima) e o número da ficha segue confirmado
       -- nela. Falhou qualquer coisa, ninguém recebe
       AND EXISTS (
         SELECT 1
           FROM public.clients AS c
           JOIN auth.users AS u ON u.id = c.auth_user_id
          WHERE c.id = consent.client_id
            AND c.shop_id = consent.shop_id
            AND u.id = consent.actor_user_id
            AND u.deleted_at IS NULL
            AND NOT coalesce(u.is_anonymous, false)
            AND u.phone_confirmed_at IS NOT NULL
            AND private.brizu_cadastro_fone_da_conta(u.phone)
                = private.brizu_cadastro_fone_nacional(c.phone)
            AND private.brizu_cadastro_tem_prova(u.id, 'phone',
                  private.brizu_cadastro_fone_da_conta(u.phone))
       )
      FROM public.client_consents AS consent
     WHERE consent.shop_id = _shop_id
       AND consent.client_id = _client_id
       AND consent.consent_type = 'marketing'
     ORDER BY
       consent.created_at DESC,
       -- no empate a recusa vem primeiro (0 antes de 1)
       CASE WHEN consent.status = 'revoked' THEN 0 ELSE 1 END ASC,
       consent.id DESC
     LIMIT 1
  ), false);
$$;

-- o aceite é de quem controla o número que vai receber: o telefone da ficha tem
-- de estar confirmado por código na própria conta. Sem isso, a equipe podia pôr o
-- e-mail de um cúmplice numa ficha com o telefone de outra pessoa, e ele aceitava
CREATE OR REPLACE FUNCTION private.brizu_telefone_e_do_titular(_telefone text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
     WHERE u.id = auth.uid()
       AND u.phone_confirmed_at IS NOT NULL
       AND u.deleted_at IS NULL
       AND NOT coalesce(u.is_anonymous, false)
       AND private.brizu_cadastro_fone_da_conta(u.phone)
           = private.brizu_cadastro_fone_nacional(_telefone)
       AND private.brizu_cadastro_tem_prova(u.id, 'phone',
             private.brizu_cadastro_fone_da_conta(u.phone)));
$$;

REVOKE ALL ON FUNCTION private.brizu_telefone_e_do_titular(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- uma linha por loja em que a conta tem ficha (clients_shop_auth_user_uniq: no
-- máximo uma ficha por loja e conta, então não há decisões a combinar)
CREATE OR REPLACE FUNCTION public.brizu_meus_consentimentos()
RETURNS TABLE(
  shop_id uuid,
  loja text,
  aceito boolean,
  atualizado_em timestamp with time zone,
  texto text,
  versao text,
  impedimento text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'consentimento: entre na sua conta' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT s.id,
         s.name,
         -- o mesmo predicado que a campanha usa: ligado = a loja pode enviar
         private.dz23_has_active_marketing_consent(c.shop_id, c.id, clock_timestamp()),
         u.created_at,
         replace(t.modelo, '{loja}', s.name),
         t.versao,
         -- por que esta conta não pode ligar (NULL: pode); a tela explica
         CASE
           WHEN public.is_shop_member(s.id, auth.uid()) THEN 'equipe'
           WHEN NOT private.brizu_telefone_e_do_titular(c.phone) THEN 'telefone_nao_confirmado'
         END
    FROM public.clients c
    JOIN public.shops s ON s.id = c.shop_id
    CROSS JOIN private.brizu_texto_do_aceite_de_marketing() t
    LEFT JOIN LATERAL (
      SELECT m.created_at
        FROM public.client_consents m
       WHERE m.shop_id = c.shop_id AND m.client_id = c.id AND m.consent_type = 'marketing'
       ORDER BY m.created_at DESC, (m.status = 'revoked') DESC, m.id DESC
       LIMIT 1
    ) u ON true
   -- só o vínculo com prova (o mesmo do /app/perfil); user_id não basta
   WHERE c.auth_user_id = auth.uid()
   ORDER BY s.name, s.id;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_meus_consentimentos() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_meus_consentimentos() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_definir_meu_consentimento(
  _shop_id uuid, _aceito boolean, _versao text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  atual_versao text;
  texto_da_loja text;
  ficha record;
  ultimo record;
  agora timestamp with time zone;
  achou boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'consentimento: entre na sua conta' USING ERRCODE = '42501';
  END IF;
  IF _aceito IS NULL THEN
    RAISE EXCEPTION 'consentimento_invalido' USING ERRCODE = '22023';
  END IF;

  IF _aceito THEN
    -- quem é da equipe pode criar ficha ligada à própria conta com o telefone de
    -- outra pessoa: na própria loja, não aceita (recusar sempre pode)
    IF public.is_shop_member(_shop_id, auth.uid()) THEN
      RAISE EXCEPTION 'consentimento_da_equipe' USING ERRCODE = '42501';
    END IF;
    SELECT t.versao, replace(t.modelo, '{loja}', s.name)
      INTO atual_versao, texto_da_loja
      FROM private.brizu_texto_do_aceite_de_marketing() t, public.shops s
     WHERE s.id = _shop_id;
    -- trava a conta antes das fichas (a mesma ordem da troca de telefone): o
    -- número não muda entre a prova e o aceite
    PERFORM 1 FROM auth.users u WHERE u.id = auth.uid() FOR SHARE;
    -- o aceite é do texto que a pessoa viu
    IF _versao IS DISTINCT FROM atual_versao THEN
      RAISE EXCEPTION 'texto_desatualizado' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- a trava nas fichas (mesma da brizu_nao_chamar_mais) serializa as decisões
  FOR ficha IN
    SELECT c.id, c.phone FROM public.clients c
     WHERE c.shop_id = _shop_id AND c.auth_user_id = auth.uid()
     ORDER BY c.id
       FOR NO KEY UPDATE
  LOOP
    achou := true;
    -- conferido com a ficha travada: o telefone não muda entre a prova e o aceite
    IF _aceito AND NOT private.brizu_telefone_e_do_titular(ficha.phone) THEN
      RAISE EXCEPTION 'telefone_nao_confirmado' USING ERRCODE = '42501';
    END IF;
    SELECT m.status, m.document_version INTO ultimo
      FROM public.client_consents m
     WHERE m.shop_id = _shop_id AND m.client_id = ficha.id AND m.consent_type = 'marketing'
     ORDER BY m.created_at DESC, (m.status = 'revoked') DESC, m.id DESC
     LIMIT 1;

    -- repetir o pedido não cria linha
    -- "já aceito" é o que a campanha considera: vencido ou de versão antiga grava de novo
    CONTINUE WHEN _aceito
      AND private.dz23_has_active_marketing_consent(_shop_id, ficha.id, clock_timestamp());
    CONTINUE WHEN NOT _aceito AND ultimo.status = 'revoked';

    -- relógio de agora, não o do início da transação: quem esperou a trava e
    -- grava por último tem de ser o último registro
    agora := clock_timestamp();
    INSERT INTO public.client_consents
      (shop_id, client_id, consent_type, document_reference, document_version,
       status, accepted_at, revoked_at, actor_user_id, origem, created_at, texto_apresentado)
    VALUES
      (_shop_id, ficha.id, 'marketing',
       CASE WHEN _aceito THEN 'aceite-de-marketing' ELSE 'revogacao-de-marketing' END,
       COALESCE(atual_versao, ultimo.document_version, '1'),
       CASE WHEN _aceito THEN 'accepted' ELSE 'revoked' END,
       CASE WHEN _aceito THEN agora END,
       CASE WHEN NOT _aceito THEN agora END,
       auth.uid(), 'app', agora, CASE WHEN _aceito THEN texto_da_loja END);
  END LOOP;

  IF NOT achou THEN
    RAISE EXCEPTION 'sem_ficha_nesta_loja' USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_definir_meu_consentimento(uuid, boolean, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_definir_meu_consentimento(uuid, boolean, text)
  TO authenticated, service_role;

-- a recusa do balcão passa a dizer de onde veio, no mesmo relógio
CREATE OR REPLACE FUNCTION public.brizu_nao_chamar_mais(_shop_id uuid, _client_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  agora timestamp with time zone;
BEGIN
  IF NOT coalesce(public.brizu_gerencia_da_loja(_shop_id, auth.uid()), false) THEN
    RAISE EXCEPTION 'só quem gerencia a loja registra este pedido' USING ERRCODE = '42501';
  END IF;

  -- a trava na ficha serializa dois cliques: um registro só
  PERFORM 1 FROM public.clients c
    WHERE c.id = _client_id AND c.shop_id = _shop_id
      FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cliente não é desta loja' USING ERRCODE = '42501';
  END IF;

  IF (SELECT m.status FROM public.client_consents m
       WHERE m.shop_id = _shop_id AND m.client_id = _client_id
         AND m.consent_type = 'marketing'
       ORDER BY m.created_at DESC, (m.status = 'revoked') DESC, m.id DESC
       LIMIT 1) = 'revoked' THEN
    RETURN;
  END IF;

  agora := clock_timestamp();
  INSERT INTO public.client_consents
    (shop_id, client_id, consent_type, document_reference, document_version,
     status, revoked_at, actor_user_id, notes, origem, created_at)
  VALUES
    (_shop_id, _client_id, 'marketing', 'pedido-para-nao-ser-chamado', '1',
     'revoked', agora, auth.uid(), 'Marcado em Clientes que sumiram: não chamar mais.',
     'equipe', agora);
END $$;

REVOKE ALL ON FUNCTION public.brizu_nao_chamar_mais(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_nao_chamar_mais(uuid, uuid) TO authenticated, service_role;

-- o aceite é de um número e de uma conta: se a ficha mudar de telefone ou de
-- conta (conta excluída, ficha solta e editada pela equipe, troca pelo titular),
-- o aceite cai. Fica uma linha nova de recusa, sem o número
CREATE OR REPLACE FUNCTION private.brizu_aceite_cai_com_a_ficha()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  ultimo record;
  agora timestamp with time zone;
BEGIN
  -- formato diferente do mesmo número não é troca
  IF private.brizu_cadastro_fone_nacional(NEW.phone)
       IS NOT DISTINCT FROM private.brizu_cadastro_fone_nacional(OLD.phone)
     AND NEW.auth_user_id IS NOT DISTINCT FROM OLD.auth_user_id THEN
    RETURN NULL;
  END IF;

  SELECT m.status, m.document_version INTO ultimo
    FROM public.client_consents m
   WHERE m.shop_id = NEW.shop_id AND m.client_id = NEW.id AND m.consent_type = 'marketing'
   ORDER BY m.created_at DESC, (m.status = 'revoked') DESC, m.id DESC
   LIMIT 1;

  IF ultimo.status = 'accepted' THEN
    agora := clock_timestamp();
    INSERT INTO public.client_consents
      (shop_id, client_id, consent_type, document_reference, document_version,
       status, revoked_at, actor_user_id, notes, created_at)
    VALUES
      (NEW.shop_id, NEW.id, 'marketing', 'telefone-ou-conta-mudou', ultimo.document_version,
       'revoked', agora, auth.uid(), 'O telefone ou a conta da ficha mudou depois do aceite.',
       agora);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.brizu_aceite_cai_com_a_ficha()
  FROM PUBLIC, anon, authenticated, service_role;

-- AFTER UPDATE sem lista de colunas: pega também o que outros gatilhos mudarem
DROP TRIGGER IF EXISTS zz_brizu_aceite_cai_com_a_ficha ON public.clients;
CREATE TRIGGER zz_brizu_aceite_cai_com_a_ficha
  AFTER UPDATE ON public.clients
  FOR EACH ROW
  WHEN (OLD.phone IS DISTINCT FROM NEW.phone OR OLD.auth_user_id IS DISTINCT FROM NEW.auth_user_id)
  EXECUTE FUNCTION private.brizu_aceite_cai_com_a_ficha();

-- o titular trocou o número da conta e uma ficha ficou no antigo (conflito na
-- troca): aquele número pode não ser mais dele
CREATE OR REPLACE FUNCTION private.brizu_aceite_cai_com_a_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  INSERT INTO public.client_consents
    (shop_id, client_id, consent_type, document_reference, document_version,
     status, revoked_at, actor_user_id, notes, created_at)
  SELECT c.shop_id, c.id, 'marketing', 'telefone-ou-conta-mudou', u.document_version,
         'revoked', clock_timestamp(), NEW.id,
         'O telefone da conta mudou e a ficha ficou no número antigo.', clock_timestamp()
    FROM public.clients c
   CROSS JOIN LATERAL (
     SELECT m.status, m.document_version
       FROM public.client_consents m
      WHERE m.shop_id = c.shop_id AND m.client_id = c.id AND m.consent_type = 'marketing'
      ORDER BY m.created_at DESC, (m.status = 'revoked') DESC, m.id DESC
      LIMIT 1
   ) u
   WHERE c.auth_user_id = NEW.id
     AND u.status = 'accepted'
     AND private.brizu_cadastro_fone_nacional(c.phone)
         IS DISTINCT FROM private.brizu_cadastro_fone_da_conta(NEW.phone);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.brizu_aceite_cai_com_a_conta()
  FROM PUBLIC, anon, authenticated, service_role;

-- o nome vem depois de dz23_identity_verified_zz_fichas, que leva o número novo
-- às fichas: aqui sobram só as que ficaram para trás
DROP TRIGGER IF EXISTS dz23_zz_brizu_aceite_cai_com_a_conta ON auth.users;
CREATE TRIGGER dz23_zz_brizu_aceite_cai_com_a_conta
  AFTER UPDATE OF phone ON auth.users
  FOR EACH ROW
  WHEN (OLD.phone IS DISTINCT FROM NEW.phone)
  EXECUTE FUNCTION private.brizu_aceite_cai_com_a_conta();

NOTIFY pgrst, 'reload schema';
COMMIT;
