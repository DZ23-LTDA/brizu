
-- P0-3: book with any available professional
CREATE OR REPLACE FUNCTION public.book_appointment_any_professional(
  _shop_id uuid,
  _service_id uuid,
  _client_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _price numeric,
  _notes text DEFAULT NULL
) RETURNS TABLE(ok boolean, appointment_id uuid, professional_id uuid, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  _prof record;
  _res record;
BEGIN
  IF _shop_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'shop_required'::text; RETURN;
  END IF;

  FOR _prof IN
    SELECT p.id
      FROM public.professionals p
     WHERE p.shop_id = _shop_id AND p.active = true
     ORDER BY (
       SELECT count(*) FROM public.appointments a
        WHERE a.professional_id = p.id
          AND a.starts_at::date = _starts_at::date
          AND a.status NOT IN ('canceled','no_show')
     ) ASC, random()
  LOOP
    SELECT * INTO _res FROM public.book_appointment_safe(
      _shop_id, _prof.id, _service_id, _client_id, _starts_at, _ends_at, _price, _notes
    );
    IF _res.ok THEN
      RETURN QUERY SELECT true, _res.appointment_id, _prof.id, NULL::text; RETURN;
    END IF;
  END LOOP;

  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'no_professional_available'::text;
END; $$;

GRANT EXECUTE ON FUNCTION public.book_appointment_any_professional(uuid, uuid, uuid, timestamptz, timestamptz, numeric, text) TO authenticated, anon, service_role;

-- P0-2: link current authenticated user's clients (called on every sign-in)
CREATE OR REPLACE FUNCTION public.link_current_auth_user_clients()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  _uid uuid := auth.uid();
  _email text;
  _phone text;
  _n integer := 0;
BEGIN
  IF _uid IS NULL THEN RETURN 0; END IF;
  SELECT u.email, COALESCE(u.raw_user_meta_data->>'phone', u.phone)
    INTO _email, _phone
    FROM auth.users u WHERE u.id = _uid;
  _n := public.link_clients_to_auth_user(_uid, _email, _phone);
  RETURN _n;
END; $$;

GRANT EXECUTE ON FUNCTION public.link_current_auth_user_clients() TO authenticated;

-- P0-2 Backfill: link existing clients to existing auth users by email/phone
DO $$
DECLARE _u record;
BEGIN
  FOR _u IN SELECT id, email, COALESCE(raw_user_meta_data->>'phone', phone) AS phone FROM auth.users LOOP
    PERFORM public.link_clients_to_auth_user(_u.id, _u.email, _u.phone);
  END LOOP;
END $$;
