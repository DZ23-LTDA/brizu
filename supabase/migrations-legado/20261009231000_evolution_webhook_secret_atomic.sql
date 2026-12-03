-- Gera ou recupera o segredo do webhook Evolution em uma única seção crítica.
--
-- O lock da linha da loja serializa inclusive o primeiro INSERT, quando ainda
-- não existe linha em shop_secrets. Assim duas conexões concorrentes sempre
-- recebem exatamente o valor que ficou persistido.

CREATE OR REPLACE FUNCTION public.get_or_create_evolution_webhook_secret(
  _shop_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  persisted_secret text;
BEGIN
  IF NOT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('supabase_admin', 'postgres')
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- A linha-pai existe para toda linha de shop_secrets e oferece um lock
  -- estável mesmo antes do primeiro segredo ser inserido.
  PERFORM 1 FROM public.shops WHERE id = _shop_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'shop_not_found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.shop_secrets (shop_id, evolution_webhook_secret)
  VALUES (_shop_id, encode(extensions.gen_random_bytes(24), 'hex'))
  ON CONFLICT (shop_id) DO NOTHING;

  SELECT evolution_webhook_secret
  INTO persisted_secret
  FROM public.shop_secrets
  WHERE shop_id = _shop_id
  FOR UPDATE;

  IF nullif(btrim(persisted_secret), '') IS NULL OR length(persisted_secret) < 16 THEN
    UPDATE public.shop_secrets
    SET evolution_webhook_secret = encode(extensions.gen_random_bytes(24), 'hex'),
        updated_at = now()
    WHERE shop_id = _shop_id
    RETURNING evolution_webhook_secret INTO persisted_secret;
  END IF;

  IF persisted_secret IS NULL OR length(persisted_secret) < 16 THEN
    RAISE EXCEPTION 'secret_persistence_failed' USING ERRCODE = 'P0001';
  END IF;
  RETURN persisted_secret;
END;
$$;

REVOKE ALL ON FUNCTION public.get_or_create_evolution_webhook_secret(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_or_create_evolution_webhook_secret(uuid)
  TO service_role;
