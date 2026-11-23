-- Inventory managers need a service catalog to configure technical consumption,
-- but service commission remains restricted to owner/admin authority.

CREATE OR REPLACE FUNCTION public.list_services_inventory_admin(_shop_id uuid)
RETURNS TABLE (
  id uuid,
  shop_id uuid,
  name text,
  category text,
  duration_minutes integer,
  price numeric,
  active boolean,
  commission_pct numeric,
  buffer_minutes integer,
  public_visible boolean,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF NOT public.can_manage_inventory(_shop_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    s.id,
    s.shop_id,
    s.name,
    s.category,
    s.duration_minutes,
    s.price,
    s.active,
    CASE
      WHEN public.is_shop_owner(_shop_id, auth.uid()) THEN s.commission_pct
      ELSE NULL::numeric
    END,
    s.buffer_minutes,
    s.public_visible,
    s.created_at,
    s.updated_at
  FROM public.services s
  WHERE s.shop_id = _shop_id
  ORDER BY s.created_at DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.list_services_inventory_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_services_inventory_admin(uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.list_services_inventory_admin(uuid) IS
  'Tenant-bound service catalog for owner/admin/manager inventory workflows; masks commission from managers.';

DO $verification$
DECLARE
  function_is_secure boolean;
BEGIN
  SELECT p.prosecdef
    INTO function_is_secure
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'list_services_inventory_admin'
    AND pg_get_function_identity_arguments(p.oid) = '_shop_id uuid';

  IF function_is_secure IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'inventory_service_catalog_verification_failed';
  END IF;
END;
$verification$;
