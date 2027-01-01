-- Rollback da 20261124003385 (troca para a Meta com o campo atual e a posse): devolve a função do schema
-- inicial. ATENÇÃO: com ela, trocar para a Meta pela tela volta a falhar sempre que o token foi salvo cifrado,
-- e a troca deixa de exigir a posse do número. Nenhum dado muda; quem já trocou fica na Meta.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.switch_whatsapp_provider(_shop_id uuid, _provider text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  _uid uuid := auth.uid();
  _previous text;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501'; END IF;
  IF _provider NOT IN ('meta', 'evolution') THEN
    RAISE EXCEPTION 'invalid provider' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_shop_primary_owner(_shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT active_whatsapp_provider INTO _previous
    FROM public.shops WHERE id = _shop_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'shop not found' USING ERRCODE = 'P0002'; END IF;
  IF _previous = _provider THEN RETURN; END IF;

  IF _provider = 'meta' AND NOT EXISTS (
    SELECT 1 FROM public.integration_providers p
     WHERE p.shop_id = _shop_id
       AND p.provider = 'cloud_api'
       AND p.kind = 'whatsapp'
       AND p.enabled = true
       AND NULLIF(p.config ->> 'phone_number_id', '') IS NOT NULL
       AND NULLIF(p.secret_refs ->> 'access_token', '') IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Meta credentials are incomplete' USING ERRCODE = '55000';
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

COMMIT;
