
CREATE OR REPLACE FUNCTION public.book_appointment_admin(
  _shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid,
  _starts_at timestamptz, _ends_at timestamptz, _price numeric, _notes text DEFAULT NULL
) RETURNS TABLE(ok boolean, appointment_id uuid, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _id uuid;
BEGIN
  IF _shop_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.shops WHERE id = _shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'shop_not_found'::text; RETURN;
  END IF;
  IF _client_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id = _client_id AND shop_id = _shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_found'::text; RETURN;
  END IF;
  IF _professional_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.professionals WHERE id = _professional_id AND shop_id = _shop_id AND active = true) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_required'::text; RETURN;
  END IF;
  IF _service_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.services WHERE id = _service_id AND shop_id = _shop_id AND active = true) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'service_required'::text; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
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
    WHERE shop_id = _shop_id AND (professional_id IS NULL OR professional_id = _professional_id)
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
END; $$;

REVOKE ALL ON FUNCTION public.book_appointment_admin(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_admin(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) TO service_role;

-- Variante "qualquer profissional" para a Sofia
CREATE OR REPLACE FUNCTION public.book_appointment_any_professional_admin(
  _shop_id uuid, _service_id uuid, _client_id uuid,
  _starts_at timestamptz, _ends_at timestamptz, _price numeric, _notes text DEFAULT NULL
) RETURNS TABLE(ok boolean, appointment_id uuid, professional_id uuid, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _pro record; _res record;
BEGIN
  FOR _pro IN
    SELECT p.id FROM public.professionals p
    WHERE p.shop_id = _shop_id AND p.active = true
    ORDER BY random()
  LOOP
    SELECT * INTO _res FROM public.book_appointment_admin(
      _shop_id, _pro.id, _service_id, _client_id, _starts_at, _ends_at, _price, _notes
    );
    IF _res.ok THEN
      RETURN QUERY SELECT true, _res.appointment_id, _pro.id, NULL::text; RETURN;
    END IF;
    IF _res.error NOT IN ('slot_taken','blocked') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, _res.error; RETURN;
    END IF;
  END LOOP;
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
END; $$;

REVOKE ALL ON FUNCTION public.book_appointment_any_professional_admin(uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_any_professional_admin(uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) TO service_role;
