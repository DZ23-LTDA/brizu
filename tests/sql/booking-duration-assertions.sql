DO $test$
DECLARE
  starts_at timestamptz := (((now() AT TIME ZONE 'America/Sao_Paulo')::date + 1) + time '10:00') AT TIME ZONE 'America/Sao_Paulo';
  delta interval;
  actual record;
BEGIN
  SELECT * INTO actual FROM public.dz23_validate_public_booking(
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000021',
    '00000000-0000-4000-8000-000000000011', starts_at, starts_at + interval '60 minutes');
  IF actual.reason IS NOT NULL OR actual.authoritative_duration_minutes IS DISTINCT FROM 60
     OR actual.authoritative_price IS DISTINCT FROM 50::numeric THEN
    RAISE EXCEPTION 'exact duration should retain authoritative service contract: %', actual;
  END IF;

  FOREACH delta IN ARRAY ARRAY[interval '1 second', interval '-1 second', interval '20 seconds', interval '-20 seconds'] LOOP
    SELECT * INTO actual FROM public.dz23_validate_public_booking(
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000021',
      '00000000-0000-4000-8000-000000000011', starts_at, starts_at + interval '60 minutes' + delta);
    IF actual.reason IS DISTINCT FROM 'duration_mismatch' THEN
      RAISE EXCEPTION 'duration offset % must fail, got %', delta, actual.reason;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public.dz23_validate_public_booking(uuid,uuid,uuid,timestamptz,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.dz23_validate_public_booking(uuid,uuid,uuid,timestamptz,timestamptz)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.dz23_validate_public_booking(uuid,uuid,uuid,timestamptz,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'internal validator must not grant direct client execution';
  END IF;
  RAISE NOTICE 'exact public booking duration assertions passed';
END;
$test$;
