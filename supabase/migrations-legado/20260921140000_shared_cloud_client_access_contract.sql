-- Shared Cloud client access contract for DZ23 Barber and DZ23 Beleza.
-- The shared Supabase project stays service-role-only by default. This migration
-- opens only the reviewed onboarding, booking, inventory and public projection
-- surfaces; RLS remains the data authorization boundary.

DO $preflight$
DECLARE
  relation_name text;
  relation_rls boolean;
  view_options text[];
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'profiles','shops','shop_members','no_show_rules','business_hours',
    'user_roles','feature_flags',
    'services','professionals','professional_services','shop_onboarding_state',
    'appointments','clients','products','suppliers','stock_movements',
    'actual_consumptions','service_consumption_templates',
    'appointment_consumption_runs','beauty_team_write_guard',
    'beauty_services_write_guard','beauty_schedule_write_guard'
  ] LOOP
    SELECT c.relrowsecurity
      INTO relation_rls
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = relation_name
       AND c.relkind IN ('r','p');

    IF NOT FOUND THEN
      RAISE EXCEPTION 'required_relation_missing:%', relation_name;
    END IF;
    IF NOT relation_rls THEN
      RAISE EXCEPTION 'required_relation_without_rls:%', relation_name;
    END IF;
  END LOOP;

  FOREACH relation_name IN ARRAY ARRAY[
    'public_services','public_professionals','marketplace_shops',
    'marketplace_shop_stats','v_low_stock'
  ] LOOP
    SELECT c.reloptions
      INTO view_options
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = relation_name
       AND c.relkind = 'v';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'required_view_missing:%', relation_name;
    END IF;
    IF NOT ('security_barrier=true' = ANY (coalesce(view_options, ARRAY[]::text[]))) THEN
      RAISE EXCEPTION 'required_view_without_security_barrier:%', relation_name;
    END IF;
  END LOOP;
END;
$preflight$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- RLS evaluates policy helpers with the caller's privileges.  Keep the helpers
-- executable by authenticated clients, but prevent their two-argument forms
-- from becoming membership/role oracles through PostgREST RPC.  End users may
-- only ask about their own JWT identity; trusted service and database sessions
-- retain the compatibility needed by internal functions and maintenance.
CREATE OR REPLACE FUNCTION public.is_shop_member(_shop_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NOT NULL
      AND _user_id IS NOT NULL
      AND _user_id = auth.uid()
    )
  )
  AND (
    EXISTS (
      SELECT 1
        FROM public.shop_members
       WHERE shop_id = _shop_id
         AND user_id = _user_id
    )
    OR EXISTS (
      SELECT 1
        FROM public.shops
       WHERE id = _shop_id
         AND owner_id = _user_id
    )
  );
$function$;

CREATE OR REPLACE FUNCTION public.is_shop_owner(_shop_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NOT NULL
      AND _user_id IS NOT NULL
      AND _user_id = auth.uid()
    )
  )
  AND (
    EXISTS (
      SELECT 1
        FROM public.shops
       WHERE id = _shop_id
         AND owner_id = _user_id
    )
    OR EXISTS (
      SELECT 1
        FROM public.shop_members
       WHERE shop_id = _shop_id
         AND user_id = _user_id
         AND role IN ('owner', 'admin')
    )
  );
$function$;

CREATE OR REPLACE FUNCTION public.is_shop_staff(_shop_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NOT NULL
      AND _user_id IS NOT NULL
      AND _user_id = auth.uid()
    )
  )
  AND (
    EXISTS (
      SELECT 1
        FROM public.shops
       WHERE id = _shop_id
         AND owner_id = _user_id
    )
    OR EXISTS (
      SELECT 1
        FROM public.shop_members
       WHERE shop_id = _shop_id
         AND user_id = _user_id
         AND role IN ('owner', 'admin', 'manager', 'reception')
    )
  );
$function$;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NOT NULL
      AND _user_id IS NOT NULL
      AND _user_id = auth.uid()
    )
  )
  AND EXISTS (
    SELECT 1
      FROM public.user_roles
     WHERE user_id = _user_id
       AND role = _role
  );
$function$;

ALTER FUNCTION public.is_shop_member(uuid)
  SET search_path = pg_catalog;
ALTER FUNCTION public.eh_cliente_do_usuario(uuid)
  SET search_path = pg_catalog;
ALTER FUNCTION public.dz23_can_write(uuid)
  SET search_path = pg_catalog;
ALTER FUNCTION public.dz23_within_professional_limit(uuid)
  SET search_path = pg_catalog;
ALTER FUNCTION public.shop_is_bookable(uuid)
  SET search_path = pg_catalog;
ALTER FUNCTION public.shop_is_not_canceled(uuid)
  SET search_path = pg_catalog;

REVOKE ALL ON FUNCTION public.is_shop_member(uuid,uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_shop_member(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_shop_owner(uuid,uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_shop_staff(uuid,uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.has_role(uuid,public.app_role)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.eh_cliente_do_usuario(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_can_write(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dz23_within_professional_limit(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_is_bookable(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_is_not_canceled(uuid)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.is_shop_member(uuid,uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_shop_owner(uuid,uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_shop_staff(uuid,uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_role(uuid,public.app_role)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.eh_cliente_do_usuario(uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dz23_can_write(uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dz23_within_professional_limit(uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.shop_is_bookable(uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.shop_is_not_canceled(uuid)
  TO authenticated, service_role;

REVOKE ALL ON TABLE
  public.profiles,
  public.shops,
  public.shop_members,
  public.user_roles,
  public.feature_flags,
  public.no_show_rules,
  public.business_hours,
  public.services,
  public.professionals,
  public.professional_services,
  public.shop_onboarding_state,
  public.appointments,
  public.clients,
  public.products,
  public.suppliers,
  public.stock_movements,
  public.actual_consumptions,
  public.service_consumption_templates,
  public.appointment_consumption_runs,
  public.beauty_team_write_guard,
  public.beauty_services_write_guard,
  public.beauty_schedule_write_guard,
  public.public_services,
  public.public_professionals,
  public.marketplace_shops,
  public.marketplace_shop_stats,
  public.v_low_stock
FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT SELECT ON TABLE public.user_roles, public.feature_flags TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.shops,
  public.shop_members,
  public.no_show_rules,
  public.business_hours,
  public.services,
  public.professionals,
  public.professional_services,
  public.shop_onboarding_state
TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.appointments,
  public.clients,
  public.products,
  public.suppliers
TO authenticated;
GRANT SELECT ON TABLE
  public.stock_movements,
  public.actual_consumptions,
  public.service_consumption_templates,
  public.appointment_consumption_runs,
  public.v_low_stock
TO authenticated;

GRANT SELECT ON TABLE
  public.public_services,
  public.public_professionals,
  public.marketplace_shops,
  public.marketplace_shop_stats
TO anon, authenticated;

REVOKE ALL ON TABLE
  public.beauty_team_write_guard,
  public.beauty_services_write_guard,
  public.beauty_schedule_write_guard
FROM PUBLIC, anon, authenticated;

ALTER FUNCTION public.create_shop_with_owner(text,text,text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.create_beauty_shop_with_owner(text,text,text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.list_public_booking_professionals(uuid,uuid)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.shop_ready_for_bookings(uuid)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.book_appointment_customer(uuid,uuid,uuid,uuid,timestamptz,timestamptz,text,text)
  SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text)
  SET search_path = pg_catalog, public, pg_temp;

REVOKE ALL ON FUNCTION public.create_shop_with_owner(text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_shop_with_owner(text,text,text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_beauty_shop_with_owner(text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_beauty_shop_with_owner(text,text,text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.list_public_booking_professionals(uuid,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_public_booking_professionals(uuid,uuid)
  TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.shop_ready_for_bookings(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shop_ready_for_bookings(uuid)
  TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.book_appointment_customer(uuid,uuid,uuid,uuid,timestamptz,timestamptz,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_customer(uuid,uuid,uuid,uuid,timestamptz,timestamptz,text,text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text)
  TO service_role;

GRANT EXECUTE ON FUNCTION public.read_beauty_onboarding_team(uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_beauty_onboarding_team(uuid,text,jsonb)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_beauty_onboarding_services(uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_beauty_onboarding_services(uuid,text,jsonb)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_beauty_onboarding_schedule(uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_beauty_onboarding_schedule(uuid,text,jsonb)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_beauty_onboarding_schedule_v2(uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_beauty_onboarding_schedule_v2(uuid,text,jsonb)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.latest_beauty_team_writer(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.latest_beauty_services_writer(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.latest_beauty_schedule_writer(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_beauty_team_snapshot() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_beauty_services_snapshot() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_beauty_schedule_snapshot() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_beauty_team_write() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_beauty_services_write() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_beauty_schedule_write() FROM PUBLIC, anon, authenticated;

DO $assertions$
BEGIN
  IF has_schema_privilege('anon','public','CREATE')
     OR has_schema_privilege('authenticated','public','CREATE') THEN
    RAISE EXCEPTION 'client_schema_create_must_remain_denied';
  END IF;
  IF NOT has_schema_privilege('anon','public','USAGE')
     OR NOT has_schema_privilege('authenticated','public','USAGE') THEN
    RAISE EXCEPTION 'client_schema_usage_missing';
  END IF;
  IF has_table_privilege('anon','public.shops','SELECT')
     OR has_table_privilege('anon','public.services','SELECT')
     OR has_table_privilege('anon','public.professionals','SELECT')
     OR has_table_privilege('anon','public.user_roles','SELECT')
     OR has_table_privilege('anon','public.feature_flags','SELECT') THEN
    RAISE EXCEPTION 'anon_base_table_access_detected';
  END IF;
  IF NOT has_table_privilege('authenticated','public.user_roles','SELECT')
     OR NOT has_table_privilege('authenticated','public.feature_flags','SELECT')
     OR has_table_privilege('authenticated','public.user_roles','INSERT')
     OR has_table_privilege('authenticated','public.feature_flags','UPDATE') THEN
    RAISE EXCEPTION 'role_or_feature_flag_acl_mismatch';
  END IF;
  IF NOT has_table_privilege('anon','public.public_services','SELECT')
     OR NOT has_table_privilege('anon','public.public_professionals','SELECT') THEN
    RAISE EXCEPTION 'public_projection_access_missing';
  END IF;
  IF has_table_privilege('authenticated','public.beauty_team_write_guard','SELECT')
     OR has_table_privilege('authenticated','public.beauty_services_write_guard','INSERT')
     OR has_table_privilege('authenticated','public.beauty_schedule_write_guard','UPDATE') THEN
    RAISE EXCEPTION 'guard_table_client_access_detected';
  END IF;
  IF has_function_privilege('anon','public.create_shop_with_owner(text,text,text)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.create_shop_with_owner(text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'shop_constructor_acl_mismatch';
  END IF;
  IF has_function_privilege('anon','public.create_beauty_shop_with_owner(text,text,text)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.create_beauty_shop_with_owner(text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'beauty_constructor_acl_mismatch';
  END IF;
  IF has_function_privilege('anon','public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'guest_booking_must_remain_server_only';
  END IF;
  IF has_function_privilege('anon','public.is_shop_member(uuid,uuid)','EXECUTE')
     OR has_function_privilege('anon','public.is_shop_owner(uuid,uuid)','EXECUTE')
     OR has_function_privilege('anon','public.is_shop_staff(uuid,uuid)','EXECUTE')
     OR has_function_privilege('anon','public.has_role(uuid,app_role)','EXECUTE')
     OR has_function_privilege('anon','public.eh_cliente_do_usuario(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.dz23_can_write(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.dz23_within_professional_limit(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.shop_is_bookable(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.shop_is_not_canceled(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'anon_policy_helper_execution_detected';
  END IF;
  IF NOT has_function_privilege('authenticated','public.is_shop_member(uuid,uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.is_shop_owner(uuid,uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.is_shop_staff(uuid,uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.has_role(uuid,app_role)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.eh_cliente_do_usuario(uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.dz23_can_write(uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.dz23_within_professional_limit(uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.shop_is_bookable(uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.shop_is_not_canceled(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'authenticated_policy_helper_execution_missing';
  END IF;
END;
$assertions$;
