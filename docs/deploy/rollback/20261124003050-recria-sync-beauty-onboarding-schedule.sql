-- Desfaz a 20261124003050: recria sync_beauty_onboarding_schedule (v1) e a _v2, como eram na migração inicial, com
-- os mesmos GRANTs. Depois, regere a ACL do corte (scripts/cutover/reconciliar-acl-funcoes.sql).
BEGIN;

CREATE FUNCTION public.sync_beauty_onboarding_schedule(_shop_id uuid, _expected_revision text, _days jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    SET lock_timeout TO '5s'
    SET statement_timeout TO '15s'
    AS $_$
DECLARE
  day jsonb; item text; seen integer[]:=ARRAY[]::integer[]; weekday_number integer;
  snapshot jsonb; desired jsonb; mirror jsonb; saved_count integer;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.shops WHERE id=_shop_id
    AND owner_id=auth.uid() AND business_type IN ('salao','estetica')) THEN
    RAISE EXCEPTION 'Schedule access forbidden' USING ERRCODE='42501';
  END IF;
  IF _expected_revision IS NULL OR _expected_revision !~ '^[0-9a-f]{32}$'
    OR _days IS NULL OR jsonb_typeof(_days)<>'array' OR pg_column_size(_days)>8192 THEN
    RAISE EXCEPTION 'Invalid schedule payload' USING ERRCODE='22023';
  END IF;
  IF jsonb_array_length(_days)<>7 THEN
    RAISE EXCEPTION 'Exactly seven weekdays are required' USING ERRCODE='22023';
  END IF;
  FOR day IN SELECT value FROM jsonb_array_elements(_days) LOOP
    IF jsonb_typeof(day)<>'object' THEN
      RAISE EXCEPTION 'Invalid schedule entry' USING ERRCODE='22023';
    END IF;
    IF NOT day ?& ARRAY['weekday','closed','opens_at','closes_at','break_start','break_end']
      OR (SELECT count(*) FROM jsonb_object_keys(day))<>6
      OR jsonb_typeof(day->'weekday')<>'number' OR (day->>'weekday') !~ '^[0-6]$'
      OR jsonb_typeof(day->'closed')<>'boolean' THEN
      RAISE EXCEPTION 'Invalid schedule fields' USING ERRCODE='22023';
    END IF;
    weekday_number:=(day->>'weekday')::integer;
    IF weekday_number=ANY(seen) THEN
      RAISE EXCEPTION 'Duplicate weekday' USING ERRCODE='22023';
    END IF;
    seen:=array_append(seen,weekday_number);
    FOREACH item IN ARRAY ARRAY['opens_at','closes_at','break_start','break_end'] LOOP
      IF jsonb_typeof(day->item) NOT IN ('null','string') OR
        (jsonb_typeof(day->item)='string' AND (day->>item) !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') THEN
        RAISE EXCEPTION 'Invalid schedule time' USING ERRCODE='22023';
      END IF;
    END LOOP;
    IF (day->>'closed')::boolean THEN
      IF day->>'opens_at' IS NOT NULL OR day->>'closes_at' IS NOT NULL
        OR day->>'break_start' IS NOT NULL OR day->>'break_end' IS NOT NULL THEN
        RAISE EXCEPTION 'Closed days must not contain working hours' USING ERRCODE='22023';
      END IF;
    ELSE
      IF day->>'opens_at' IS NULL OR day->>'closes_at' IS NULL
        OR day->>'opens_at'>=day->>'closes_at'
        OR ((day->>'break_start' IS NULL)<>(day->>'break_end' IS NULL)) THEN
        RAISE EXCEPTION 'Invalid working interval' USING ERRCODE='22023';
      END IF;
      IF day->>'break_start' IS NOT NULL AND (day->>'break_start'>=day->>'break_end'
        OR day->>'break_start'<day->>'opens_at' OR day->>'break_end'>day->>'closes_at') THEN
        RAISE EXCEPTION 'Invalid break interval' USING ERRCODE='22023';
      END IF;
    END IF;
  END LOOP;
  SELECT jsonb_agg(value ORDER BY (value->>'weekday')::integer),
    jsonb_object_agg((ARRAY['sun','mon','tue','wed','thu','fri','sat'])[(value->>'weekday')::integer+1],
      jsonb_build_object('open',coalesce(value->>'opens_at',''),'close',coalesce(value->>'closes_at',''),'closed',(value->>'closed')::boolean))
    INTO desired,mirror FROM jsonb_array_elements(_days);

  PERFORM pg_advisory_xact_lock(hashtextextended('beauty-schedule:'||_shop_id::text,0));
  snapshot:=public.read_beauty_onboarding_schedule(_shop_id);
  IF snapshot->>'revision'<>_expected_revision THEN
    RAISE EXCEPTION 'Schedule changed; reload and review' USING ERRCODE='PT409';
  END IF;
  -- The UI projection has minute precision; compare typed values too so a
  -- legacy seconds/fractions value cannot masquerade as the requested minute.
  IF snapshot->'days'=desired AND snapshot->'public_hours'=mirror AND NOT EXISTS (
    SELECT 1 FROM public.business_hours h JOIN jsonb_to_recordset(desired) AS d(
      weekday integer,closed boolean,opens_at time,closes_at time,break_start time,break_end time)
      ON h.weekday=d.weekday WHERE h.shop_id=_shop_id AND
      (h.closed,h.opens_at,h.closes_at,h.break_start,h.break_end) IS DISTINCT FROM
      (d.closed,d.opens_at,d.closes_at,d.break_start,d.break_end)
  ) THEN RETURN snapshot; END IF;

  INSERT INTO public.business_hours(shop_id,weekday,closed,opens_at,closes_at,break_start,break_end)
    SELECT _shop_id,(value->>'weekday')::smallint,(value->>'closed')::boolean,
      (value->>'opens_at')::time,(value->>'closes_at')::time,
      (value->>'break_start')::time,(value->>'break_end')::time FROM jsonb_array_elements(desired)
    ON CONFLICT(shop_id,weekday) DO UPDATE SET closed=excluded.closed,
      opens_at=excluded.opens_at,closes_at=excluded.closes_at,
      break_start=excluded.break_start,break_end=excluded.break_end
    WHERE (business_hours.closed,business_hours.opens_at,business_hours.closes_at,business_hours.break_start,business_hours.break_end)
      IS DISTINCT FROM (excluded.closed,excluded.opens_at,excluded.closes_at,excluded.break_start,excluded.break_end);
  UPDATE public.shops SET business_hours=mirror WHERE id=_shop_id AND owner_id=auth.uid()
    AND business_type IN ('salao','estetica');
  GET DIAGNOSTICS saved_count=ROW_COUNT;
  IF saved_count<>1 THEN RAISE EXCEPTION 'Schedule mirror write forbidden' USING ERRCODE='42501'; END IF;
  snapshot:=public.read_beauty_onboarding_schedule(_shop_id);
  IF snapshot->'days' IS DISTINCT FROM desired OR snapshot->'public_hours' IS DISTINCT FROM mirror OR EXISTS (
    SELECT 1 FROM public.business_hours h JOIN jsonb_to_recordset(desired) AS d(
      weekday integer,closed boolean,opens_at time,closes_at time,break_start time,break_end time)
      ON h.weekday=d.weekday WHERE h.shop_id=_shop_id AND
      (h.closed,h.opens_at,h.closes_at,h.break_start,h.break_end) IS DISTINCT FROM
      (d.closed,d.opens_at,d.closes_at,d.break_start,d.break_end)
  ) THEN
    RAISE EXCEPTION 'Schedule write not fully authorized' USING ERRCODE='42501';
  END IF;
  RETURN snapshot;
END;
$_$;

CREATE FUNCTION public.sync_beauty_onboarding_schedule_v2(_shop_id uuid, _expected_revision text, _days jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    SET lock_timeout TO '5s'
    SET statement_timeout TO '15s'
    AS $$
BEGIN
  PERFORM public.sync_beauty_onboarding_schedule(_shop_id,_expected_revision,_days);
  -- The writer's transaction lock is held through this response snapshot.
  RETURN public.read_beauty_onboarding_schedule_v2(_shop_id);
END;
$$;

REVOKE ALL ON FUNCTION public.sync_beauty_onboarding_schedule(_shop_id uuid, _expected_revision text, _days jsonb) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.sync_beauty_onboarding_schedule(_shop_id uuid, _expected_revision text, _days jsonb) TO service_role;
GRANT ALL ON FUNCTION public.sync_beauty_onboarding_schedule(_shop_id uuid, _expected_revision text, _days jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.sync_beauty_onboarding_schedule_v2(_shop_id uuid, _expected_revision text, _days jsonb) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.sync_beauty_onboarding_schedule_v2(_shop_id uuid, _expected_revision text, _days jsonb) TO service_role;
GRANT ALL ON FUNCTION public.sync_beauty_onboarding_schedule_v2(_shop_id uuid, _expected_revision text, _days jsonb) TO authenticated;

COMMIT;
