-- Shared Barber/Beauty booking contract: enforce exact service duration.
-- Additive correction; apply only through the shared QA rollout/backup gate.
BEGIN;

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

  -- Compare the exact instant: rounding minutes accepts +/-29 seconds of
  -- client-controlled duration and violates the authoritative service window.
  IF _ends_at IS DISTINCT FROM (_starts_at + make_interval(mins => _service.duration_minutes)) THEN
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

COMMIT;
