BEGIN;

DO $contract$
DECLARE
  table_name text;
  table_oid regclass;
  role_name text;
  privilege_name text;
BEGIN
  IF has_function_privilege(
    'anon', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE'
  ) OR has_function_privilege(
    'authenticated', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE'
  ) OR NOT has_function_privilege(
    'service_role', 'public.shop_ready_for_bookings(uuid)', 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'detailed readiness ACL contract failed';
  END IF;

  IF NOT has_function_privilege(
    'anon', 'public.dz23_shop_ready_for_booking(uuid)', 'EXECUTE'
  ) OR NOT has_function_privilege(
    'authenticated', 'public.dz23_shop_ready_for_booking(uuid)', 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'public readiness wrapper contract failed';
  END IF;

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
      CONTINUE;
    END IF;

    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      FOREACH privilege_name IN ARRAY ARRAY[
        'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'
      ] LOOP
        IF has_table_privilege(role_name, table_oid, privilege_name) THEN
          RAISE EXCEPTION 'internal table ACL contract failed: public.% % %',
            table_name, role_name, privilege_name;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
END;
$contract$;

ROLLBACK;
