-- Desfaz a 20261124003070: recria read_beauty_onboarding_schedule_v2, sync_beauty_onboarding_services e
-- sync_beauty_onboarding_team, como eram na migração inicial, com os mesmos GRANTs. Depois, regere a ACL do corte
-- (scripts/cutover/reconciliar-acl-funcoes.sql). Se for desfazer a 003050 também, desfaça ESTA primeiro: a
-- sync_beauty_onboarding_schedule_v2 (003050) chama a read_beauty_onboarding_schedule_v2 (daqui).
BEGIN;

CREATE FUNCTION public.read_beauty_onboarding_schedule_v2(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.shops
    WHERE id=_shop_id AND owner_id=auth.uid() AND business_type IN ('salao','estetica')) THEN
    RAISE EXCEPTION 'Schedule access forbidden' USING ERRCODE='42501';
  END IF;
  WITH hours AS MATERIALIZED (SELECT h.* FROM public.business_hours h WHERE h.shop_id=_shop_id),
  shop AS MATERIALIZED (SELECT business_hours,timezone FROM public.shops WHERE id=_shop_id)
  SELECT jsonb_build_object(
    'revision',md5(jsonb_build_object(
      'rows',coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY weekday) FROM hours h),'[]'::jsonb),
      'mirror',(SELECT business_hours FROM shop),'timezone',(SELECT timezone FROM shop))::text),
    'days',coalesce((SELECT jsonb_agg(jsonb_build_object('weekday',weekday,'closed',closed,
      'opens_at',to_char(opens_at,'HH24:MI'),'closes_at',to_char(closes_at,'HH24:MI'),
      'break_start',to_char(break_start,'HH24:MI'),'break_end',to_char(break_end,'HH24:MI')) ORDER BY weekday) FROM hours),'[]'::jsonb),
    'public_hours',(SELECT business_hours FROM shop),'timezone',(SELECT timezone FROM shop),
    'day_evidence',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'weekday',h.weekday,
      'row_revision',md5(to_jsonb(h)::text),
      'metadata_revision',md5((to_jsonb(h)-ARRAY['weekday','closed','opens_at','closes_at','break_start','break_end','updated_at'])::text),
      'requires_normalization',EXISTS(SELECT 1 FROM unnest(ARRAY[h.opens_at,h.closes_at,h.break_start,h.break_end]) t
        WHERE t IS NOT NULL AND (h.closed OR extract(second FROM t)<>0 OR t='24:00'::time))
    ) ORDER BY h.weekday) FROM hours h),'[]'::jsonb)
  ) INTO result;
  RETURN result;
END;
$$;

CREATE FUNCTION public.sync_beauty_onboarding_services(_shop_id uuid, _expected_revision text, _services jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    SET lock_timeout TO '5s'
    SET statement_timeout TO '15s'
    AS $_$
DECLARE
  snapshot jsonb;
  service jsonb;
  service_id uuid;
  desired_ids uuid[] := ARRAY[]::uuid[];
  normalized_category text;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops WHERE id=_shop_id AND owner_id=auth.uid()
      AND business_type IN ('salao','estetica')
  ) THEN RAISE EXCEPTION 'Services access forbidden' USING ERRCODE='42501'; END IF;
  IF _expected_revision IS NULL OR _expected_revision !~ '^[0-9a-f]{32}$'
    OR _services IS NULL OR jsonb_typeof(_services)<>'array'
    OR pg_column_size(_services)>1048576 OR jsonb_array_length(_services)>500 THEN
    RAISE EXCEPTION 'Invalid services payload' USING ERRCODE='22023';
  END IF;

  FOR service IN SELECT value FROM jsonb_array_elements(_services) LOOP
    IF jsonb_typeof(service)<>'object'
      OR NOT service ?& ARRAY['id','name','category','duration_minutes','price_cents','active','public_visible','buffer_minutes']
      OR service - ARRAY['id','name','category','duration_minutes','price_cents','active','public_visible','buffer_minutes'] <> '{}'::jsonb
      OR jsonb_typeof(service->'id')<>'string'
      OR jsonb_typeof(service->'name')<>'string'
      OR (jsonb_typeof(service->'category') NOT IN ('string','null'))
      OR jsonb_typeof(service->'duration_minutes')<>'number'
      OR jsonb_typeof(service->'price_cents')<>'number'
      OR jsonb_typeof(service->'active')<>'boolean'
      OR jsonb_typeof(service->'public_visible')<>'boolean'
      OR jsonb_typeof(service->'buffer_minutes')<>'number'
      OR length(btrim(service->>'name')) NOT BETWEEN 2 AND 120
      OR (jsonb_typeof(service->'category')='string' AND length(btrim(service->>'category'))>80)
      OR service->>'duration_minutes' !~ '^[0-9]+$'
      OR (service->>'duration_minutes')::integer NOT BETWEEN 5 AND 1440
      OR service->>'price_cents' !~ '^[0-9]+$'
      OR (service->>'price_cents')::bigint NOT BETWEEN 0 AND 100000000
      OR service->>'buffer_minutes' !~ '^[0-9]+$'
      OR (service->>'buffer_minutes')::integer NOT BETWEEN 0 AND 480 THEN
      RAISE EXCEPTION 'Invalid service entry' USING ERRCODE='22023';
    END IF;
    service_id := (service->>'id')::uuid;
    IF service_id IS NULL OR service_id=ANY(desired_ids) THEN
      RAISE EXCEPTION 'Duplicate or missing service' USING ERRCODE='22023';
    END IF;
    desired_ids := array_append(desired_ids,service_id);
  END LOOP;

  PERFORM pg_advisory_xact_lock(hashtextextended('beauty-services:' || _shop_id::text,0));
  PERFORM 1 FROM public.shops WHERE id=_shop_id AND owner_id=auth.uid()
    AND business_type IN ('salao','estetica') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Services access forbidden' USING ERRCODE='42501'; END IF;
  IF NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION 'Service changes unavailable for this plan' USING ERRCODE='42501';
  END IF;
  PERFORM id FROM public.services WHERE shop_id=_shop_id ORDER BY id FOR UPDATE;
  snapshot := public.read_beauty_onboarding_services(_shop_id);
  IF snapshot->>'revision' IS DISTINCT FROM _expected_revision THEN
    RAISE EXCEPTION 'Services changed; reload before saving' USING ERRCODE='PT409';
  END IF;

  UPDATE public.services SET active=false,public_visible=false,updated_at=now()
    WHERE shop_id=_shop_id AND NOT id=ANY(desired_ids)
      AND (active IS DISTINCT FROM false OR public_visible IS DISTINCT FROM false);

  FOR service IN SELECT value FROM jsonb_array_elements(_services) ORDER BY value->>'id' LOOP
    service_id := (service->>'id')::uuid;
    normalized_category := NULLIF(btrim(service->>'category'),'');
    IF EXISTS (SELECT 1 FROM public.services WHERE id=service_id AND shop_id=_shop_id) THEN
      UPDATE public.services SET
        name=btrim(service->>'name'), category=normalized_category,
        duration_minutes=(service->>'duration_minutes')::integer,
        price=((service->>'price_cents')::bigint / 100.0)::numeric,
        active=(service->>'active')::boolean,
        public_visible=(service->>'public_visible')::boolean,
        buffer_minutes=(service->>'buffer_minutes')::integer,
        updated_at=now()
      WHERE id=service_id AND shop_id=_shop_id AND (
        name,category,duration_minutes,price,active,public_visible,buffer_minutes
      ) IS DISTINCT FROM (
        btrim(service->>'name'),normalized_category,
        (service->>'duration_minutes')::integer,
        ((service->>'price_cents')::bigint / 100.0)::numeric,
        (service->>'active')::boolean,(service->>'public_visible')::boolean,
        (service->>'buffer_minutes')::integer
      );
    ELSE
      INSERT INTO public.services(
        id,shop_id,name,category,duration_minutes,price,active,public_visible,buffer_minutes
      ) VALUES (
        service_id,_shop_id,btrim(service->>'name'),normalized_category,
        (service->>'duration_minutes')::integer,
        ((service->>'price_cents')::bigint / 100.0)::numeric,
        (service->>'active')::boolean,(service->>'public_visible')::boolean,
        (service->>'buffer_minutes')::integer
      );
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(_services) item
    LEFT JOIN public.services saved ON saved.id=(item->>'id')::uuid AND saved.shop_id=_shop_id
    WHERE saved.id IS NULL OR (
      saved.name,saved.category,saved.duration_minutes,round(saved.price*100)::bigint,
      saved.active,saved.public_visible,saved.buffer_minutes
    ) IS DISTINCT FROM (
      btrim(item->>'name'),NULLIF(btrim(item->>'category'),''),
      (item->>'duration_minutes')::integer,(item->>'price_cents')::bigint,
      (item->>'active')::boolean,(item->>'public_visible')::boolean,
      (item->>'buffer_minutes')::integer
    )
  ) OR EXISTS (
    SELECT 1 FROM public.services WHERE shop_id=_shop_id AND NOT id=ANY(desired_ids)
      AND (active OR public_visible)
  ) THEN RAISE EXCEPTION 'Service changes not permitted in full' USING ERRCODE='42501'; END IF;

  RETURN public.read_beauty_onboarding_services(_shop_id);
EXCEPTION
  WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'Invalid service value' USING ERRCODE='22023';
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Services changed; reload before saving' USING ERRCODE='PT409';
END;
$_$;

CREATE FUNCTION public.sync_beauty_onboarding_team(_shop_id uuid, _expected_revision text, _professionals jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    SET lock_timeout TO '5s'
    SET statement_timeout TO '15s'
    AS $_$
DECLARE
  snapshot jsonb;
  person jsonb;
  v_professional_id uuid;
  service_ids uuid[];
  desired_ids uuid[] := ARRAY[]::uuid[];
  removed_ids uuid[];
  expected_people jsonb;
  actual_people jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops WHERE id=_shop_id AND owner_id=auth.uid()
      AND business_type IN ('salao','estetica')
  ) THEN RAISE EXCEPTION 'Team access forbidden' USING ERRCODE='42501'; END IF;
  IF _expected_revision IS NULL OR _expected_revision !~ '^[0-9a-f]{32}$'
     OR _professionals IS NULL OR jsonb_typeof(_professionals)<>'array'
     OR pg_column_size(_professionals)>1048576 THEN
    RAISE EXCEPTION 'Invalid team payload' USING ERRCODE='22023';
  END IF;
  IF jsonb_array_length(_professionals)>500 THEN
    RAISE EXCEPTION 'Team payload too large' USING ERRCODE='22023';
  END IF;
  FOR person IN SELECT value FROM jsonb_array_elements(_professionals) LOOP
    IF jsonb_typeof(person)<>'object' THEN
      RAISE EXCEPTION 'Invalid team entry' USING ERRCODE='22023';
    END IF;
    IF NOT person ?& ARRAY['id','name','service_ids']
      OR person - ARRAY['id','name','service_ids'] <> '{}'::jsonb
      OR jsonb_typeof(person->'id')<>'string' OR jsonb_typeof(person->'name')<>'string'
      OR jsonb_typeof(person->'service_ids')<>'array'
      OR length(btrim(person->>'name')) NOT BETWEEN 2 AND 200 THEN
      RAISE EXCEPTION 'Invalid team entry' USING ERRCODE='22023';
    END IF;
    v_professional_id := (person->>'id')::uuid;
    IF v_professional_id IS NULL OR v_professional_id=ANY(desired_ids) THEN
      RAISE EXCEPTION 'Duplicate or missing professional' USING ERRCODE='22023';
    END IF;
    desired_ids := array_append(desired_ids,v_professional_id);
    IF jsonb_array_length(person->'service_ids')>500 OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(person->'service_ids') s WHERE jsonb_typeof(s)<>'string'
    ) THEN RAISE EXCEPTION 'Invalid service selection' USING ERRCODE='22023'; END IF;
    SELECT coalesce(array_agg(s::uuid),ARRAY[]::uuid[]) INTO service_ids FROM jsonb_array_elements_text(person->'service_ids') s;
    IF cardinality(service_ids)<>(SELECT count(DISTINCT s) FROM unnest(service_ids) s) THEN
      RAISE EXCEPTION 'Duplicate service selection' USING ERRCODE='22023';
    END IF;
  END LOOP;

  PERFORM pg_advisory_xact_lock(hashtextextended('beauty-team:' || _shop_id::text,0));
  PERFORM 1 FROM public.shops WHERE id=_shop_id AND owner_id=auth.uid()
    AND business_type IN ('salao','estetica') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Team access forbidden' USING ERRCODE='42501'; END IF;
  IF NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION 'Team changes unavailable for this plan' USING ERRCODE='42501';
  END IF;
  PERFORM id FROM public.professionals WHERE shop_id=_shop_id ORDER BY id FOR UPDATE;
  snapshot := public.read_beauty_onboarding_team(_shop_id);
  IF snapshot->>'revision' IS DISTINCT FROM _expected_revision THEN
    RAISE EXCEPTION 'Team changed; reload before saving' USING ERRCODE='PT409';
  END IF;
  SELECT coalesce(array_agg(id),ARRAY[]::uuid[]) INTO removed_ids FROM public.professionals
    WHERE shop_id=_shop_id AND NOT id=ANY(desired_ids);
  IF cardinality(removed_ids)>0 AND public.beauty_team_has_dependencies(_shop_id,removed_ids) THEN
    RAISE EXCEPTION 'Professional has dependent records; manage it from the team panel' USING ERRCODE='23503';
  END IF;
  -- Release the quota only after validating safe removal. Any later failure
  -- rolls this deletion and its service links back with the whole transaction.
  DELETE FROM public.professionals WHERE shop_id=_shop_id AND id=ANY(removed_ids);

  FOR person IN SELECT value FROM jsonb_array_elements(_professionals) ORDER BY value->>'id' LOOP
    v_professional_id := (person->>'id')::uuid;
    SELECT coalesce(array_agg(s::uuid),ARRAY[]::uuid[]) INTO service_ids FROM jsonb_array_elements_text(person->'service_ids') s;
    PERFORM id FROM public.services WHERE shop_id=_shop_id AND id=ANY(service_ids) ORDER BY id FOR KEY SHARE;
    IF (SELECT count(*) FROM public.services WHERE shop_id=_shop_id AND id=ANY(service_ids))<>cardinality(service_ids) THEN
      RAISE EXCEPTION 'Service selection unavailable' USING ERRCODE='42501';
    END IF;
    IF EXISTS (SELECT 1 FROM public.professionals WHERE id=v_professional_id AND shop_id=_shop_id) THEN
      UPDATE public.professionals SET name=btrim(person->>'name')
        WHERE id=v_professional_id AND shop_id=_shop_id AND name IS DISTINCT FROM btrim(person->>'name');
    ELSE
      INSERT INTO public.professionals(id,shop_id,name,active) VALUES(v_professional_id,_shop_id,btrim(person->>'name'),true);
    END IF;
    DELETE FROM public.professional_services ps WHERE ps.shop_id=_shop_id
      AND ps.professional_id=v_professional_id AND NOT ps.service_id=ANY(service_ids);
    INSERT INTO public.professional_services(shop_id,professional_id,service_id)
      SELECT _shop_id,v_professional_id,s FROM unnest(service_ids) s
      ON CONFLICT(professional_id,service_id) DO NOTHING;
  END LOOP;
  snapshot := public.read_beauty_onboarding_team(_shop_id);
  SELECT coalesce(jsonb_agg(p - 'user_id' ORDER BY p->>'id'),'[]'::jsonb)
    INTO actual_people FROM jsonb_array_elements(snapshot->'professionals') p;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id',(p->>'id')::uuid,'name',btrim(p->>'name'),
      'service_ids',coalesce((SELECT jsonb_agg(s::uuid ORDER BY s::uuid)
        FROM jsonb_array_elements_text(p->'service_ids') s),'[]'::jsonb)
    ) ORDER BY (p->>'id')::uuid),'[]'::jsonb)
    INTO expected_people FROM jsonb_array_elements(_professionals) p;
  IF actual_people IS DISTINCT FROM expected_people THEN
    RAISE EXCEPTION 'Team changes not permitted in full' USING ERRCODE='42501';
  END IF;
  RETURN snapshot;
EXCEPTION
  WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Invalid team identifier' USING ERRCODE='22023';
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Team changed; reload before saving' USING ERRCODE='PT409';
END;
$_$;

REVOKE ALL ON FUNCTION public.read_beauty_onboarding_schedule_v2(_shop_id uuid) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.read_beauty_onboarding_schedule_v2(_shop_id uuid) TO service_role;
GRANT ALL ON FUNCTION public.read_beauty_onboarding_schedule_v2(_shop_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.sync_beauty_onboarding_services(_shop_id uuid, _expected_revision text, _services jsonb) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.sync_beauty_onboarding_services(_shop_id uuid, _expected_revision text, _services jsonb) TO service_role;
GRANT ALL ON FUNCTION public.sync_beauty_onboarding_services(_shop_id uuid, _expected_revision text, _services jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.sync_beauty_onboarding_team(_shop_id uuid, _expected_revision text, _professionals jsonb) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.sync_beauty_onboarding_team(_shop_id uuid, _expected_revision text, _professionals jsonb) TO service_role;
GRANT ALL ON FUNCTION public.sync_beauty_onboarding_team(_shop_id uuid, _expected_revision text, _professionals jsonb) TO authenticated;

COMMIT;
