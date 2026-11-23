DROP POLICY IF EXISTS "Cli: public booking self insert" ON public.clients;
DROP POLICY IF EXISTS "Cli: public booking self update" ON public.clients;
DROP POLICY IF EXISTS "Cli: public booking self read" ON public.clients;

CREATE POLICY "Cli: public booking self read"
ON public.clients
FOR SELECT
TO authenticated
USING (auth_user_id = auth.uid() OR user_id = auth.uid());

CREATE POLICY "Cli: public booking self insert"
ON public.clients
FOR INSERT
TO authenticated
WITH CHECK (auth_user_id = auth.uid() OR user_id = auth.uid());

CREATE POLICY "Cli: public booking self update"
ON public.clients
FOR UPDATE
TO authenticated
USING (auth_user_id = auth.uid() OR user_id = auth.uid())
WITH CHECK (auth_user_id = auth.uid() OR user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.book_appointment_safe(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _price numeric, _notes text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _id uuid;
  _auth_user_id uuid;
BEGIN
  _auth_user_id := auth.uid();

  IF _auth_user_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'not_authenticated'::text; RETURN;
  END IF;

  IF _shop_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops
    WHERE id = _shop_id
      AND marketplace_visible = true
      AND plan_status = 'active'
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'shop_not_found'::text; RETURN;
  END IF;

  IF _client_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.clients
    WHERE id = _client_id
      AND shop_id = _shop_id
      AND (auth_user_id = _auth_user_id OR user_id = _auth_user_id)
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_allowed'::text; RETURN;
  END IF;

  IF _professional_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.professionals WHERE id = _professional_id AND shop_id = _shop_id AND active = true
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_required'::text; RETURN;
  END IF;

  IF _service_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.services WHERE id = _service_id AND shop_id = _shop_id AND active = true
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'service_required'::text; RETURN;
  END IF;

  IF _starts_at IS NULL OR _ends_at IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_date'::text; RETURN;
  END IF;

  IF _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_time'::text; RETURN;
  END IF;

  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_date'::text; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id
      AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'blocked'::text; RETURN;
  END IF;

  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes)
  VALUES (_shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 'confirmed', COALESCE(_price, 0), _notes)
  RETURNING id INTO _id;

  RETURN QUERY SELECT true, _id, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, NULL::uuid, 'internal_error'::text;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.book_appointment_safe(uuid, uuid, uuid, uuid, timestamp with time zone, timestamp with time zone, numeric, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.book_appointment_safe(uuid, uuid, uuid, uuid, timestamp with time zone, timestamp with time zone, numeric, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_safe(uuid, uuid, uuid, uuid, timestamp with time zone, timestamp with time zone, numeric, text) TO service_role;