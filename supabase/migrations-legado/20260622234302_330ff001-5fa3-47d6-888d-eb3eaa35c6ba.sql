DROP POLICY IF EXISTS "Appt: anon book" ON public.appointments;

CREATE OR REPLACE FUNCTION public.upsert_public_booking_client(_shop_id uuid, _name text, _phone text, _email text DEFAULT NULL::text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _auth_user_id uuid;
  _client_id uuid;
BEGIN
  _auth_user_id := auth.uid();

  IF _auth_user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  IF _shop_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = _shop_id
      AND marketplace_visible = true
      AND plan_status = 'active'
  ) THEN
    RAISE EXCEPTION 'shop_not_found';
  END IF;

  IF length(trim(coalesce(_name, ''))) < 2 THEN
    RAISE EXCEPTION 'invalid_name';
  END IF;

  IF length(regexp_replace(coalesce(_phone, ''), '\\D', '', 'g')) < 10 THEN
    RAISE EXCEPTION 'invalid_phone';
  END IF;

  SELECT id INTO _client_id
  FROM public.clients
  WHERE shop_id = _shop_id
    AND phone = _phone
  LIMIT 1;

  IF _client_id IS NULL THEN
    INSERT INTO public.clients (shop_id, name, phone, email, auth_user_id, user_id)
    VALUES (_shop_id, trim(_name), _phone, nullif(trim(coalesce(_email, '')), ''), _auth_user_id, _auth_user_id)
    RETURNING id INTO _client_id;
    RETURN _client_id;
  END IF;

  UPDATE public.clients
  SET
    name = trim(_name),
    email = coalesce(nullif(trim(coalesce(_email, '')), ''), email),
    auth_user_id = coalesce(auth_user_id, _auth_user_id),
    user_id = coalesce(user_id, _auth_user_id),
    updated_at = now()
  WHERE id = _client_id
    AND (auth_user_id IS NULL OR auth_user_id = _auth_user_id)
    AND (user_id IS NULL OR user_id = _auth_user_id)
  RETURNING id INTO _client_id;

  IF _client_id IS NULL THEN
    RAISE EXCEPTION 'client_already_linked';
  END IF;

  RETURN _client_id;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.upsert_public_booking_client(uuid, text, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.upsert_public_booking_client(uuid, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_public_booking_client(uuid, text, text, text) TO service_role;