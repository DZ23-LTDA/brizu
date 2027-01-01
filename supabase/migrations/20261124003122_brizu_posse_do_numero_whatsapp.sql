-- B2 (pré-homologação, ALTO do achado B): posse do phone_number_id da Meta.
--
-- Antes, config->>'phone_number_id' era texto livre: qualquer dona gravava o número de outra loja, e o
-- webhook não tinha como saber de quem era o número. O lote B já recusa o id declarado por duas lojas
-- (ninguém recebe); este fecha a origem:
--   1) um phone_number_id não-vazio só pode estar em UMA linha de WhatsApp (índice único parcial);
--   2) a posse provada vira estado explícito na linha: quando foi provada, por qual conta comercial da
--      Meta (WABA) e por qual usuário do Brizu. Quem prova é o servidor: ao salvar as credenciais e ao
--      testar a conexão, ele pergunta à Graph API, com o token da própria loja, se o número pertence ao
--      WABA informado. O webhook só entrega mensagem para linha com posse provada;
--   3) o gatilho private.brizu_guarda_posse_do_numero_whatsapp:
--      - impede que o navegador (a política ip_primary_owner_only deixa a dona gravar a linha pela API
--        REST) grave as colunas de posse ou ponha/troque o phone_number_id: isso só pelo servidor, que
--        prova antes;
--      - em qualquer gravação, trocar o trio que a prova conferiu (phone_number_id, WABA em
--        config->>'waba_id' ou o token, em credentials_enc->>'accessToken' ou no legado
--        secret_refs->>'access_token') sem gravar uma prova nova na mesma operação apaga a posse: a
--        posse é a prova de que o trio SALVO confere na Meta, e trio novo exige prova nova. A dona
--        pode mudar WABA e token pela API REST, mas perde a posse até o servidor provar de novo.
--      - sessão direta de administrador (postgres, supabase_admin) passa como servidor: é operação
--        de banco, não caminho do app; não use para marcar posse sem prova.
--
-- As linhas de hoje ficam "a confirmar" (posse nula): a migração NÃO as marca como provadas. O painel
-- pede à dona que salve as credenciais de novo para o Brizu conferir na Meta.
--
-- Se já houver o mesmo phone_number_id em mais de uma linha, a migração PARA sem mudar nada e diz quantos
-- são; não se escolhe dona (mesmo padrão da 20261124003095). A tabela é travada antes de contar, para
-- nenhuma gravação nova criar duplicata entre a conferência e o índice.
-- Pré-voo: passo 36. Roteiro: item 1.36.
-- Rollback: docs/deploy/rollback/20261124003122-desfaz-posse-do-numero-whatsapp.sql.
BEGIN;

SET LOCAL lock_timeout = '5s';

LOCK TABLE public.integration_providers IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  v_ids bigint;
BEGIN
  SELECT count(*)
    INTO v_ids
    FROM (
      SELECT config->>'phone_number_id'
        FROM public.integration_providers
       WHERE kind = 'whatsapp'
         AND coalesce(config->>'phone_number_id', '') <> ''
       GROUP BY config->>'phone_number_id'
      HAVING count(*) > 1
    ) repetidos;
  IF v_ids > 0 THEN
    RAISE EXCEPTION 'B2: % phone_number_id do WhatsApp aparece(m) em mais de uma linha; nada foi mudado.', v_ids
      USING HINT = 'Liste com: SELECT config->>''phone_number_id'' AS id, shop_id, enabled FROM public.integration_providers '
                || 'WHERE kind = ''whatsapp'' AND config->>''phone_number_id'' IN (SELECT config->>''phone_number_id'' '
                || 'FROM public.integration_providers WHERE kind = ''whatsapp'' GROUP BY 1 HAVING count(*) > 1); '
                || 'confirme com as lojas de quem é o número, limpe o id da linha errada e rode a migração de novo. '
                || 'O pré-voo (passo 36) mostra a mesma contagem.';
  END IF;
END
$$;

ALTER TABLE public.integration_providers
  ADD COLUMN phone_ownership_verified_at timestamptz,
  ADD COLUMN phone_ownership_waba_id text,
  -- sem FK para auth.users: um ON DELETE SET NULL faria o Auth (supabase_auth_admin) gravar a linha
  -- ao apagar a conta, e o gatilho abaixo o barraria; o id fica como registro de quem provou
  ADD COLUMN phone_ownership_verified_by uuid;

COMMENT ON COLUMN public.integration_providers.phone_ownership_verified_at IS
  'Quando o servidor provou, pela Graph API e com o token da loja, que o phone_number_id pertence ao WABA. Nulo: a confirmar (o webhook não entrega).';
COMMENT ON COLUMN public.integration_providers.phone_ownership_waba_id IS
  'O WABA (conta comercial da Meta) que listou o phone_number_id na prova.';
COMMENT ON COLUMN public.integration_providers.phone_ownership_verified_by IS
  'O usuário do Brizu que salvou ou testou a conexão quando a posse foi provada (registro; sem FK, sobrevive à exclusão da conta).';

CREATE UNIQUE INDEX integration_providers_whatsapp_phone_number_id_unico
  ON public.integration_providers ((config->>'phone_number_id'))
  WHERE kind = 'whatsapp' AND coalesce(config->>'phone_number_id', '') <> '';

CREATE FUNCTION private.brizu_guarda_posse_do_numero_whatsapp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_servidor boolean := coalesce(auth.role(), '') = 'service_role'
                        OR session_user IN ('supabase_admin', 'postgres');
  v_id_antes text;
  v_id_depois text := nullif(NEW.config->>'phone_number_id', '');
BEGIN
  IF NEW.kind IS DISTINCT FROM 'whatsapp' AND (TG_OP = 'INSERT' OR OLD.kind IS DISTINCT FROM 'whatsapp') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT v_servidor
       AND (v_id_depois IS NOT NULL
            OR NEW.phone_ownership_verified_at IS NOT NULL
            OR NEW.phone_ownership_waba_id IS NOT NULL
            OR NEW.phone_ownership_verified_by IS NOT NULL) THEN
      RAISE EXCEPTION 'forbidden: o número do WhatsApp e a posse dele só são gravados pelo servidor, que confere na Meta'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  v_id_antes := nullif(OLD.config->>'phone_number_id', '');

  IF NOT v_servidor
     AND (v_id_depois IS DISTINCT FROM v_id_antes
          OR NEW.kind IS DISTINCT FROM OLD.kind
          OR NEW.phone_ownership_verified_at IS DISTINCT FROM OLD.phone_ownership_verified_at
          OR NEW.phone_ownership_waba_id IS DISTINCT FROM OLD.phone_ownership_waba_id
          OR NEW.phone_ownership_verified_by IS DISTINCT FROM OLD.phone_ownership_verified_by) THEN
    RAISE EXCEPTION 'forbidden: o número do WhatsApp e a posse dele só são gravados pelo servidor, que confere na Meta'
      USING ERRCODE = '42501';
  END IF;

  -- trio trocado (número, WABA ou token; ou o número apagado) sem prova nova nesta mesma gravação: a
  -- posse antiga não vale para ele
  IF (v_id_depois IS DISTINCT FROM v_id_antes
      OR nullif(NEW.config->>'waba_id', '') IS DISTINCT FROM nullif(OLD.config->>'waba_id', '')
      OR NEW.credentials_enc->>'accessToken' IS DISTINCT FROM OLD.credentials_enc->>'accessToken'
      OR NEW.secret_refs->>'access_token' IS DISTINCT FROM OLD.secret_refs->>'access_token')
     AND NEW.phone_ownership_verified_at IS NOT DISTINCT FROM OLD.phone_ownership_verified_at THEN
    NEW.phone_ownership_verified_at := NULL;
    NEW.phone_ownership_waba_id := NULL;
    NEW.phone_ownership_verified_by := NULL;
  END IF;

  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION private.brizu_guarda_posse_do_numero_whatsapp() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER brizu_guarda_posse_do_numero_whatsapp
  BEFORE INSERT OR UPDATE ON public.integration_providers
  FOR EACH ROW EXECUTE FUNCTION private.brizu_guarda_posse_do_numero_whatsapp();

COMMIT;
