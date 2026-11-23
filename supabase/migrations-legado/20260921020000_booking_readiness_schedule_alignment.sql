-- Aligns the public booking readiness gate with the same normalized schedule
-- table used by availability and book_appointment_guest.
CREATE OR REPLACE FUNCTION public.shop_ready_for_bookings(_shop_id uuid)
RETURNS TABLE(ready boolean, missing text[])
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_missing text[] := '{}';
  v_name text; v_slug text; v_plan_status text;
  v_bookings_enabled boolean; v_ready boolean;
  v_address text; v_city text;
begin
  select s.name, s.slug, s.plan_status, s.bookings_enabled, s.address, s.city
    into v_name, v_slug, v_plan_status, v_bookings_enabled, v_address, v_city
  from public.shops s where s.id = _shop_id;

  if not found then
    v_missing := array_append(v_missing, 'shop_not_found');
    ready := false; missing := v_missing; return next; return;
  end if;

  if v_name is null or length(trim(v_name)) < 2 then
    v_missing := array_append(v_missing, 'business_not_configured');
  end if;
  if coalesce(nullif(btrim(v_address),''), nullif(btrim(v_city),'')) is null then
    v_missing := array_append(v_missing, 'no_location');
  end if;
  if v_plan_status <> 'active' then
    v_missing := array_append(v_missing, 'plan_not_active');
  end if;
  if not coalesce(v_bookings_enabled, false) then
    v_missing := array_append(v_missing, 'bookings_disabled');
  end if;
  if v_slug is null or v_slug !~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$' then
    v_missing := array_append(v_missing, 'invalid_slug');
  end if;
  if not exists (
    select 1 from public.services sv
    where sv.shop_id = _shop_id and sv.active = true and sv.public_visible = true
  ) then
    v_missing := array_append(v_missing, 'no_public_active_service');
  end if;
  if not exists (
    select 1 from public.professionals p
    where p.shop_id = _shop_id and p.active = true
  ) then
    v_missing := array_append(v_missing, 'no_active_professional');
  end if;
  if not exists (
    select 1 from public.business_hours bh
    where bh.shop_id = _shop_id
      and bh.closed = false
      and bh.opens_at is not null
      and bh.closes_at is not null
  ) then
    v_missing := array_append(v_missing, 'no_valid_schedule');
  end if;

  v_ready := cardinality(v_missing) = 0;
  ready := v_ready; missing := v_missing; return next;
end;
$function$;

-- Preserve the existing owner. Managed Supabase migration execution does not
-- permit the application migration role to transfer ownership to an internal
-- platform role; CREATE OR REPLACE retains the already-audited function owner.
REVOKE ALL ON FUNCTION public.shop_ready_for_bookings(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.shop_ready_for_bookings(uuid) TO anon, authenticated, service_role;
