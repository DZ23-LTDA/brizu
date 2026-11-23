BEGIN;

DO $guard$
DECLARE
  detailed_ready oid := to_regprocedure('public.shop_ready_for_bookings(uuid)');
  public_ready oid := to_regprocedure('public.dz23_shop_ready_for_booking(uuid)');
  public_ready_definition text;
BEGIN
  IF detailed_ready IS NULL THEN
    RAISE EXCEPTION 'SECURITY_ADVISOR_DETAILED_READINESS_FUNCTION_MISSING';
  END IF;
  IF public_ready IS NULL THEN
    RAISE EXCEPTION 'SECURITY_ADVISOR_PUBLIC_READINESS_WRAPPER_MISSING';
  END IF;

  SELECT pg_get_functiondef(public_ready)
    INTO public_ready_definition;
  IF position('public.shop_ready_for_bookings' IN public_ready_definition) = 0 THEN
    RAISE EXCEPTION 'SECURITY_ADVISOR_PUBLIC_READINESS_WRAPPER_DRIFT';
  END IF;
END;
$guard$;

REVOKE EXECUTE ON FUNCTION public.shop_ready_for_bookings(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shop_ready_for_bookings(uuid)
  TO service_role;

DO $acl_hardening$
DECLARE
  table_name text;
  table_oid regclass;
  role_name text;
  privilege_name text;
  hardened_count integer := 0;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'beauty_schedule_write_guard',
    'beauty_services_write_guard',
    'beauty_team_write_guard',
    'blog_generation_runs',
    'evolution_instances',
    'google_busy_intervals',
    'google_calendar_connections',
    'google_connect_invites',
    'idempotency_keys',
    'passkey_challenges',
    'rate_limit_buckets',
    'sofia_dispatch_outbox',
    'tenant_credentials',
    'wa_otp_codes',
    'webhook_events'
  ]
  LOOP
    table_oid := to_regclass(format('public.%I', table_name));
    IF table_oid IS NULL THEN
      RAISE NOTICE 'security advisor ACL target absent in this schema: public.%', table_name;
      CONTINUE;
    END IF;

    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON TABLE %s FROM PUBLIC, anon, authenticated',
      table_oid
    );

    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      FOREACH privilege_name IN ARRAY ARRAY[
        'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'
      ] LOOP
        IF has_table_privilege(role_name, table_oid, privilege_name) THEN
          RAISE EXCEPTION 'SECURITY_ADVISOR_TABLE_PRIVILEGE_REMAINS:public.%:%:%',
            table_name, role_name, privilege_name;
        END IF;
      END LOOP;
    END LOOP;

    hardened_count := hardened_count + 1;
  END LOOP;

  RAISE NOTICE 'security advisor ACL hardening applied to % present internal tables',
    hardened_count;
END;
$acl_hardening$;

DO $postcheck$
BEGIN
  IF has_function_privilege(
    'anon', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE'
  ) OR has_function_privilege(
    'authenticated', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'SECURITY_ADVISOR_DETAILED_READINESS_STILL_PUBLIC';
  END IF;

  IF NOT has_function_privilege(
    'service_role', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'SECURITY_ADVISOR_DETAILED_READINESS_BACKEND_BLOCKED';
  END IF;

  IF NOT has_function_privilege(
    'anon', 'public.dz23_shop_ready_for_booking(uuid)', 'EXECUTE'
  ) OR NOT has_function_privilege(
    'authenticated', 'public.dz23_shop_ready_for_booking(uuid)', 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'SECURITY_ADVISOR_PUBLIC_READINESS_WRAPPER_BLOCKED';
  END IF;
END;
$postcheck$;

COMMIT;
