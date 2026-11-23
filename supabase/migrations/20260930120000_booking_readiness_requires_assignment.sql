-- A shop is bookable only when at least one public service has an active,
-- assigned professional. list_public_booking_professionals and the booking
-- mutation already require this association; readiness must agree with them.
-- Apply to the shared Cloud only after the QA backup/restore gate.
BEGIN;

CREATE OR REPLACE FUNCTION public.shop_ready_for_bookings(_shop_id uuid)
RETURNS TABLE(ready boolean, missing text[])
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_missing text[] := '{}';
  v_name text; v_slug text; v_plan_status text;
  v_bookings_enabled boolean; v_ready boolean;
  v_address text; v_city text;
BEGIN
  SELECT s.name, s.slug, s.plan_status, s.bookings_enabled, s.address, s.city
    INTO v_name, v_slug, v_plan_status, v_bookings_enabled, v_address, v_city
  FROM public.shops s WHERE s.id = _shop_id;

  IF NOT FOUND THEN
    v_missing := array_append(v_missing, 'shop_not_found');
    ready := false; missing := v_missing; RETURN NEXT; RETURN;
  END IF;

  IF v_name IS NULL OR length(trim(v_name)) < 2 THEN
    v_missing := array_append(v_missing, 'business_not_configured');
  END IF;
  IF coalesce(nullif(btrim(v_address),''), nullif(btrim(v_city),'')) IS NULL THEN
    v_missing := array_append(v_missing, 'no_location');
  END IF;
  IF v_plan_status <> 'active' THEN
    v_missing := array_append(v_missing, 'plan_not_active');
  END IF;
  IF NOT coalesce(v_bookings_enabled, false) THEN
    v_missing := array_append(v_missing, 'bookings_disabled');
  END IF;
  IF v_slug IS NULL OR v_slug !~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$' THEN
    v_missing := array_append(v_missing, 'invalid_slug');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.services sv
    WHERE sv.shop_id = _shop_id AND sv.active = true AND sv.public_visible = true
  ) THEN
    v_missing := array_append(v_missing, 'no_public_active_service');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals p
    WHERE p.shop_id = _shop_id AND p.active = true
  ) THEN
    v_missing := array_append(v_missing, 'no_active_professional');
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.professional_services ps
    JOIN public.services sv
      ON sv.id = ps.service_id AND sv.shop_id = ps.shop_id
    JOIN public.professionals p
      ON p.id = ps.professional_id AND p.shop_id = ps.shop_id
    WHERE ps.shop_id = _shop_id
      AND sv.active = true AND sv.public_visible = true
      AND p.active = true
  ) THEN
    v_missing := array_append(v_missing, 'no_bookable_service_professional');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.business_hours bh
    WHERE bh.shop_id = _shop_id
      AND bh.closed = false
      AND bh.opens_at IS NOT NULL
      AND bh.closes_at IS NOT NULL
  ) THEN
    v_missing := array_append(v_missing, 'no_valid_schedule');
  END IF;

  v_ready := cardinality(v_missing) = 0;
  ready := v_ready; missing := v_missing; RETURN NEXT;
END;
$function$;

REVOKE ALL ON FUNCTION public.shop_ready_for_bookings(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.shop_ready_for_bookings(uuid)
  TO anon, authenticated, service_role;

COMMIT;
