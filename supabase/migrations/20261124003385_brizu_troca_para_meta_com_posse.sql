-- R64-F (V9): trocar o provedor do WhatsApp para a Meta pela tela sempre falhava.
--
-- public.switch_whatsapp_provider procurava o token só em secret_refs->>'access_token'. Desde que o
-- servidor passou a cifrar as credenciais, salvar pela tela grava o token em credentials_enc->>'accessToken'
-- e apaga o de secret_refs: a dona salvava, a Meta confirmava o número, e a troca respondia "Meta credentials
-- are incomplete". Agora a função aceita o campo atual (ou o legado, das linhas de antes da cifra).
--
-- E passa a exigir a posse provada do número (phone_ownership_verified_at, 20261124003122): sem ela o
-- webhook não entrega mensagem, e trocar deixaria a loja sem WhatsApp achando que está no ar. A recusa por
-- posse tem mensagem própria, para a tela dizer o que fazer.
--
-- Mesma assinatura, mesmo dono e mesma permissão (CREATE OR REPLACE): a ACL do corte não muda. Quem já está
-- na Meta não é mexido.
-- Roteiro: item 1.85. Rollback: docs/deploy/rollback/20261124003385-desfaz-troca-para-meta-com-posse.sql.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.switch_whatsapp_provider(_shop_id uuid, _provider text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  _uid uuid := auth.uid();
  _previous text;
  _posse timestamptz;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501'; END IF;
  -- NULL passaria pelo NOT IN sem recusa
  IF _provider IS NULL OR _provider NOT IN ('meta', 'evolution') THEN
    RAISE EXCEPTION 'invalid provider' USING ERRCODE = '22023';
  END IF;
  -- só TRUE passa: resposta nula é recusa
  IF public.is_shop_primary_owner(_shop_id, _uid) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT active_whatsapp_provider INTO _previous
    FROM public.shops WHERE id = _shop_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'shop not found' USING ERRCODE = 'P0002'; END IF;
  IF _previous = _provider THEN RETURN; END IF;

  IF _provider = 'meta' THEN
    -- FOR SHARE: a linha não perde o token nem a posse entre a conferência e a troca
    SELECT p.phone_ownership_verified_at INTO _posse
      FROM public.integration_providers p
     WHERE p.shop_id = _shop_id
       AND p.provider = 'cloud_api'
       AND p.kind = 'whatsapp'
       AND p.enabled = true
       AND NULLIF(p.config ->> 'phone_number_id', '') IS NOT NULL
       AND (NULLIF(p.credentials_enc ->> 'accessToken', '') IS NOT NULL
            OR NULLIF(p.secret_refs ->> 'access_token', '') IS NOT NULL)
       FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Meta credentials are incomplete' USING ERRCODE = '55000';
    END IF;
    IF _posse IS NULL THEN
      RAISE EXCEPTION 'Meta phone ownership not verified' USING ERRCODE = '55000';
    END IF;
  END IF;

  UPDATE public.shops
     SET active_whatsapp_provider = _provider
   WHERE id = _shop_id;

  INSERT INTO public.whatsapp_audit_logs (
    shop_id, user_id, action, provider, metadata
  ) VALUES (
    _shop_id, _uid, 'switch_provider', _provider,
    jsonb_build_object('previous', _previous)
  );
END;
$$;

-- prova: o corpo novo está no lugar e a permissão é a de antes (só autenticado e servidor)
DO $$
DECLARE
  v_fn oid := 'public.switch_whatsapp_provider(uuid,text)'::regprocedure;
BEGIN
  IF (SELECT prosrc FROM pg_proc WHERE oid = v_fn) NOT LIKE '%phone_ownership_verified_at%credentials_enc%' THEN
    RAISE EXCEPTION 'R64-F: a troca de provedor não ficou com o campo atual e a posse';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_fn)
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'R64-F: a permissão da troca de provedor não é a esperada';
  END IF;
END
$$;

COMMIT;
