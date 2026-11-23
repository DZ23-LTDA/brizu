BEGIN;

-- Canonical shared contract for DZ23 Barber and DZ23 Beleza.
-- This migration is intentionally identical in both repositories.

DROP POLICY IF EXISTS "public can view services of listed shops" ON public.services;

CREATE OR REPLACE VIEW public.public_services
WITH (security_invoker = false, security_barrier = true) AS
SELECT
  sv.id,
  sv.shop_id,
  sv.name,
  sv.category,
  sv.price,
  sv.duration_minutes,
  sv.active,
  sv.created_at,
  sv.updated_at
FROM public.services sv
JOIN public.shops sh ON sh.id = sv.shop_id
WHERE sv.active = true
  AND sv.public_visible = true
  AND sh.marketplace_visible = true
  AND sh.plan_status = 'active';

REVOKE ALL ON public.public_services FROM PUBLIC;
GRANT SELECT ON public.public_services TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_public_booking_professionals(
  _shop_id uuid,
  _service_id uuid
) RETURNS TABLE(
  id uuid,
  name text,
  photo_url text,
  specialty text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p.id, p.name, p.photo_url, p.specialty
  FROM public.professionals p
  JOIN public.professional_services ps
    ON ps.shop_id = p.shop_id
   AND ps.professional_id = p.id
  JOIN public.services sv
    ON sv.shop_id = ps.shop_id
   AND sv.id = ps.service_id
  JOIN public.shops sh ON sh.id = p.shop_id
  WHERE p.shop_id = _shop_id
    AND sv.id = _service_id
    AND p.active = true
    AND sv.active = true
    AND sv.public_visible = true
    AND sh.marketplace_visible = true
    AND sh.plan_status = 'active'
    AND sh.bookings_enabled = true
  ORDER BY p.name, p.id;
$function$;

REVOKE ALL ON FUNCTION public.list_public_booking_professionals(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_public_booking_professionals(uuid, uuid)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.resolve_public_booking_window(
  _shop_id uuid,
  _service_id uuid,
  _local_date date,
  _local_time time without time zone
) RETURNS TABLE(starts_at timestamptz, ends_at timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  _timezone text;
  _duration integer;
  _start timestamptz;
BEGIN
  SELECT sh.timezone, sv.duration_minutes
  INTO _timezone, _duration
  FROM public.shops sh
  JOIN public.services sv ON sv.shop_id = sh.id
  WHERE sh.id = _shop_id
    AND sv.id = _service_id
    AND sh.marketplace_visible = true
    AND sh.plan_status = 'active'
    AND sh.bookings_enabled = true
    AND sv.active = true
    AND sv.public_visible = true;

  IF NOT FOUND OR _timezone IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_timezone_names tz WHERE tz.name = _timezone
  ) THEN
    RETURN;
  END IF;

  _start := (_local_date + _local_time) AT TIME ZONE _timezone;
  RETURN QUERY SELECT _start, _start + make_interval(mins => _duration);
END;
$function$;

REVOKE ALL ON FUNCTION public.resolve_public_booking_window(uuid, uuid, date, time)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_public_booking_window(uuid, uuid, date, time)
  TO service_role;

CREATE OR REPLACE FUNCTION public.dz23_validate_public_booking(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz
) RETURNS TABLE(
  reason text,
  authoritative_price numeric,
  authoritative_duration_minutes integer
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  _timezone text;
  _service record;
  _hours record;
  _local_start timestamp without time zone;
  _local_end timestamp without time zone;
  _open_local timestamp without time zone;
  _close_local timestamp without time zone;
  _break_start_local timestamp without time zone;
  _break_end_local timestamp without time zone;
  _weekday smallint;
  _duration integer;
BEGIN
  SELECT sh.timezone
  INTO _timezone
  FROM public.shops sh
  WHERE sh.id = _shop_id
    AND sh.marketplace_visible = true
    AND sh.plan_status = 'active'
    AND sh.bookings_enabled = true
  FOR KEY SHARE;

  IF NOT FOUND OR NOT public.dz23_shop_ready_for_booking(_shop_id) THEN
    RETURN QUERY SELECT 'shop_not_ready_for_booking'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  IF _timezone IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_timezone_names tz WHERE tz.name = _timezone
  ) THEN
    RETURN QUERY SELECT 'shop_timezone_invalid'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  SELECT sv.price, sv.duration_minutes
  INTO _service
  FROM public.services sv
  WHERE sv.id = _service_id
    AND sv.shop_id = _shop_id
    AND sv.active = true
    AND sv.public_visible = true
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'service_not_found'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  PERFORM 1
  FROM public.professionals p
  WHERE p.id = _professional_id
    AND p.shop_id = _shop_id
    AND p.active = true
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'professional_required'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  PERFORM 1
  FROM public.professional_services ps
  WHERE ps.shop_id = _shop_id
    AND ps.professional_id = _professional_id
    AND ps.service_id = _service_id
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'professional_service_mismatch'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  IF _starts_at IS NULL OR _ends_at IS NULL
     OR _starts_at <= now() OR _ends_at <= _starts_at
     OR _starts_at > now() + interval '90 days' THEN
    RETURN QUERY SELECT 'invalid_window'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  _duration := round(extract(epoch FROM (_ends_at - _starts_at)) / 60)::integer;
  IF _duration <> _service.duration_minutes THEN
    RETURN QUERY SELECT 'duration_mismatch'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  _local_start := _starts_at AT TIME ZONE _timezone;
  _local_end := _ends_at AT TIME ZONE _timezone;
  _weekday := extract(dow FROM _local_start)::smallint;

  SELECT bh.opens_at, bh.closes_at, bh.break_start, bh.break_end, bh.closed
  INTO _hours
  FROM public.business_hours bh
  WHERE bh.shop_id = _shop_id AND bh.weekday = _weekday
  FOR KEY SHARE;

  IF NOT FOUND OR _hours.closed OR _hours.opens_at IS NULL OR _hours.closes_at IS NULL THEN
    RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  _open_local := date_trunc('day', _local_start) + _hours.opens_at;
  _close_local := date_trunc('day', _local_start) + _hours.closes_at;
  IF _hours.closes_at <= _hours.opens_at THEN
    _close_local := _close_local + interval '1 day';
  END IF;

  IF _local_start < _open_local OR _local_end > _close_local THEN
    RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
    RETURN;
  END IF;

  IF _hours.break_start IS NOT NULL AND _hours.break_end IS NOT NULL THEN
    _break_start_local := date_trunc('day', _local_start) + _hours.break_start;
    IF _hours.break_start < _hours.opens_at THEN
      _break_start_local := _break_start_local + interval '1 day';
    END IF;
    _break_end_local := date_trunc('day', _local_start) + _hours.break_end;
    IF _hours.break_end <= _hours.break_start OR _hours.break_end < _hours.opens_at THEN
      _break_end_local := _break_end_local + interval '1 day';
    END IF;
    IF _local_start < _break_end_local AND _local_end > _break_start_local THEN
      RETURN QUERY SELECT 'outside_business_hours'::text, NULL::numeric, NULL::integer;
      RETURN;
    END IF;
  END IF;

  RETURN QUERY SELECT NULL::text, _service.price, _service.duration_minutes;
END;
$function$;

REVOKE ALL ON FUNCTION public.dz23_validate_public_booking(
  uuid, uuid, uuid, timestamptz, timestamptz
) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.book_appointment_guest(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _guest_name text,
  _guest_phone text,
  _guest_email text DEFAULT NULL,
  _notes text DEFAULT NULL,
  _idempotency_key text DEFAULT NULL
) RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  _validation record;
  _client uuid;
  _appointment uuid;
  _stored record;
  _request_hash text;
  _normalized_email text;
BEGIN
  _guest_name := nullif(trim(coalesce(_guest_name, '')), '');
  _guest_phone := nullif(regexp_replace(coalesce(_guest_phone, ''), '[^0-9+]', '', 'g'), '');
  _normalized_email := nullif(lower(trim(coalesce(_guest_email, ''))), '');

  IF _guest_name IS NULL OR length(_guest_name) < 2 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'guest_name_invalid'::text;
    RETURN;
  END IF;
  IF _guest_phone IS NULL OR length(_guest_phone) < 8 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'guest_phone_invalid'::text;
    RETURN;
  END IF;

  _request_hash := encode(
    extensions.digest(
      concat_ws(chr(31), _shop_id::text, _professional_id::text, _service_id::text,
        _starts_at::text, _ends_at::text, _guest_name, _guest_phone,
        coalesce(_normalized_email, ''), coalesce(_notes, '')),
      'sha256'
    ),
    'hex'
  );

  IF _idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('public_booking:' || _idempotency_key, 0));

    SELECT i.scope, i.response_body, i.expires_at
    INTO _stored
    FROM public.idempotency_keys i
    WHERE i.key = _idempotency_key
    FOR UPDATE;

    IF FOUND AND _stored.expires_at > now() THEN
      IF _stored.scope <> 'public_booking'
         OR _stored.response_body ->> 'request_hash' IS DISTINCT FROM _request_hash THEN
        RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'idempotency_key_reused'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT
        coalesce((_stored.response_body ->> 'ok')::boolean, false),
        nullif(_stored.response_body ->> 'appointment_id', '')::uuid,
        nullif(_stored.response_body ->> 'client_id', '')::uuid,
        _stored.response_body ->> 'error';
      RETURN;
    END IF;

    IF FOUND THEN
      DELETE FROM public.idempotency_keys WHERE key = _idempotency_key;
    END IF;
  END IF;

  SELECT * INTO _validation
  FROM public.dz23_validate_public_booking(
    _shop_id, _professional_id, _service_id, _starts_at, _ends_at
  );
  IF _validation.reason IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, _validation.reason;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.professional_id = _professional_id
      AND a.status NOT IN ('canceled', 'no_show')
      AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks b
    WHERE b.shop_id = _shop_id
      AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
      AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.calendar_busy_blocks c
    WHERE c.professional_id = _professional_id
      AND c.start_time < _ends_at AND c.end_time > _starts_at
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'professional_busy_google_calendar'::text;
    RETURN;
  END IF;

  SELECT c.id INTO _client
  FROM public.clients c
  WHERE c.shop_id = _shop_id
    AND c.phone = _guest_phone
    AND c.auth_user_id IS NULL
  ORDER BY c.created_at
  LIMIT 1
  FOR UPDATE;

  IF _client IS NULL THEN
    INSERT INTO public.clients (shop_id, name, phone, email, user_id, auth_user_id)
    VALUES (_shop_id, _guest_name, _guest_phone, _normalized_email, NULL, NULL)
    RETURNING id INTO _client;
  ELSIF _normalized_email IS NOT NULL THEN
    UPDATE public.clients
    SET email = coalesce(email, _normalized_email), updated_at = now()
    WHERE id = _client;
  END IF;

  INSERT INTO public.appointments (
    shop_id, professional_id, service_id, client_id,
    starts_at, ends_at, status, price, notes
  ) VALUES (
    _shop_id, _professional_id, _service_id, _client,
    _starts_at, _ends_at, 'pending', _validation.authoritative_price,
    nullif(left(trim(coalesce(_notes, '')), 500), '')
  ) RETURNING id INTO _appointment;

  IF _idempotency_key IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (
      key, scope, response_status, response_body, expires_at
    ) VALUES (
      _idempotency_key,
      'public_booking',
      201,
      jsonb_build_object(
        'ok', true,
        'appointment_id', _appointment,
        'client_id', _client,
        'error', NULL,
        'request_hash', _request_hash
      ),
      now() + interval '24 hours'
    );
  END IF;

  RETURN QUERY SELECT true, _appointment, _client, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
END;
$function$;

REVOKE ALL ON FUNCTION public.book_appointment_guest(
  uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.book_appointment_guest(
  uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text
) TO service_role;

CREATE OR REPLACE FUNCTION public.book_appointment_customer(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _client_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _notes text DEFAULT NULL,
  _idempotency_key text DEFAULT NULL
) RETURNS TABLE(ok boolean, appointment_id uuid, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  _user_id uuid := auth.uid();
  _validation record;
  _appointment uuid;
  _stored record;
  _request_hash text;
BEGIN
  IF _user_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'not_authenticated'::text;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.clients c
    WHERE c.id = _client_id
      AND c.shop_id = _shop_id
      AND (c.auth_user_id = _user_id OR c.user_id = _user_id)
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_allowed'::text;
    RETURN;
  END IF;

  _request_hash := encode(
    extensions.digest(
      concat_ws(chr(31), _user_id::text, _shop_id::text, _professional_id::text,
        _service_id::text, _client_id::text, _starts_at::text, _ends_at::text,
        coalesce(_notes, '')),
      'sha256'
    ),
    'hex'
  );

  IF _idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('customer_booking:' || _idempotency_key, 0));
    SELECT i.scope, i.response_body, i.expires_at
    INTO _stored
    FROM public.idempotency_keys i
    WHERE i.key = _idempotency_key
    FOR UPDATE;
    IF FOUND AND _stored.expires_at > now() THEN
      IF _stored.scope <> 'customer_booking'
         OR _stored.response_body ->> 'request_hash' IS DISTINCT FROM _request_hash THEN
        RETURN QUERY SELECT false, NULL::uuid, 'idempotency_key_reused'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT
        coalesce((_stored.response_body ->> 'ok')::boolean, false),
        nullif(_stored.response_body ->> 'appointment_id', '')::uuid,
        _stored.response_body ->> 'error';
      RETURN;
    END IF;
    IF FOUND THEN
      DELETE FROM public.idempotency_keys WHERE key = _idempotency_key;
    END IF;
  END IF;

  SELECT * INTO _validation
  FROM public.dz23_validate_public_booking(
    _shop_id, _professional_id, _service_id, _starts_at, _ends_at
  );
  IF _validation.reason IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, _validation.reason;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.professional_id = _professional_id
      AND a.status NOT IN ('canceled', 'no_show')
      AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks b
    WHERE b.shop_id = _shop_id
      AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
      AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND h.held_by <> _user_id
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.calendar_busy_blocks c
    WHERE c.professional_id = _professional_id
      AND c.start_time < _ends_at AND c.end_time > _starts_at
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_busy_google_calendar'::text;
    RETURN;
  END IF;

  INSERT INTO public.appointments (
    shop_id, professional_id, service_id, client_id,
    starts_at, ends_at, status, price, notes
  ) VALUES (
    _shop_id, _professional_id, _service_id, _client_id,
    _starts_at, _ends_at, 'pending', _validation.authoritative_price,
    nullif(left(trim(coalesce(_notes, '')), 500), '')
  ) RETURNING id INTO _appointment;

  IF _idempotency_key IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (
      key, scope, response_status, response_body, expires_at
    ) VALUES (
      _idempotency_key,
      'customer_booking',
      201,
      jsonb_build_object(
        'ok', true,
        'appointment_id', _appointment,
        'error', NULL,
        'request_hash', _request_hash
      ),
      now() + interval '24 hours'
    );
  END IF;

  RETURN QUERY SELECT true, _appointment, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
END;
$function$;

REVOKE ALL ON FUNCTION public.book_appointment_customer(
  uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.book_appointment_customer(
  uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text
) TO authenticated;

REVOKE ALL ON FUNCTION public.book_appointment_safe(
  uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text
) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.upsert_public_booking_client(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

DO $block$
BEGIN
  IF to_regprocedure(
    'public.book_appointment_any_professional(uuid,uuid,uuid,timestamptz,timestamptz,numeric,text)'
  ) IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.book_appointment_any_professional('
      || 'uuid, uuid, uuid, timestamptz, timestamptz, numeric, text) '
      || 'FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END;
$block$;

COMMENT ON FUNCTION public.book_appointment_guest(
  uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text
) IS 'Internal service-role mutation for public booking; HTTP routes enforce rate limits and vertical boundaries.';

COMMENT ON FUNCTION public.book_appointment_customer(
  uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text
) IS 'Authenticated customer booking with tenant ownership and server-authoritative price, service, professional and schedule validation.';

COMMIT;
