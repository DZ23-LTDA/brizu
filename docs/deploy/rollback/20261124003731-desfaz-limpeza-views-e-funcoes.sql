-- Desfaz a 20261124003731: recria as 4 views e as funções como estavam, com as mesmas permissões.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.dz23_can_manage_beauty_schedule(_shop_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
  select exists (
    select 1
    from public.shops shop
    where shop.id = _shop_id
      and shop.business_type in ('salao', 'estetica')
      and (
        coalesce(auth.role(), '') = 'service_role'
        or session_user in ('postgres', 'supabase_admin')
        or (
          (
            shop.owner_id = auth.uid()
            or exists (
              select 1
              from public.shop_members member
              where member.shop_id = shop.id
                and member.user_id = auth.uid()
                and member.role in ('owner', 'admin', 'manager')
            )
            or public.has_role(auth.uid(), 'super_admin'::public.app_role)
          )
          and (
            public.dz23_can_write(shop.id)
            or public.has_role(auth.uid(), 'super_admin'::public.app_role)
          )
        )
      )
  );
$function$;

REVOKE EXECUTE ON ROUTINE public.dz23_can_manage_beauty_schedule(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON ROUTINE public.dz23_can_manage_beauty_schedule(uuid) TO service_role;

COMMENT ON FUNCTION public.dz23_can_manage_beauty_schedule(_shop_id uuid) IS 'Nested Beauty schedule authorization gate. Requires a Beauty vertical; human callers also require owner/admin/manager RBAC and a writable plan. Backend roles retain the operational plan bypass.';

CREATE FUNCTION public.dz23_replace_professional_schedule(_shop_id uuid, _professional_id uuid, _days jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
begin
  if not public.dz23_can_manage_beauty_schedule(_shop_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if _days is null or jsonb_typeof(_days) <> 'array'
     or jsonb_array_length(_days) > 7 or pg_column_size(_days) > 32768 then
    raise exception 'invalid_schedule' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.professionals professional
    where professional.id = _professional_id and professional.shop_id = _shop_id
  ) then
    raise sqlstate 'PT404' using message = 'professional_not_found';
  end if;
  if exists (
    select 1
    from jsonb_to_recordset(_days) as day_row(weekday integer, is_open boolean, start_time time, end_time time)
    where day_row.weekday not between 0 and 6
       or day_row.is_open is null
       or (day_row.is_open and (
         day_row.start_time is null
         or day_row.end_time is null
         or day_row.end_time <= day_row.start_time
       ))
  ) or (
    select count(*) <> count(distinct day_row.weekday)
    from jsonb_to_recordset(_days) as day_row(weekday integer)
  ) then
    raise exception 'invalid_schedule' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('professional-schedule:' || _professional_id::text, 0)
  );
  delete from public.professional_regular_schedule
  where shop_id = _shop_id and professional_id = _professional_id;
  insert into public.professional_regular_schedule (
    shop_id, professional_id, weekday, start_time, end_time
  )
  select _shop_id, _professional_id, day_row.weekday, day_row.start_time, day_row.end_time
  from jsonb_to_recordset(_days) as day_row(
    weekday integer,
    is_open boolean,
    start_time time,
    end_time time
  )
  where day_row.is_open;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'weekday', schedule.weekday,
      'start_time', schedule.start_time,
      'end_time', schedule.end_time
    ) order by schedule.weekday)
    from public.professional_regular_schedule schedule
    where schedule.shop_id = _shop_id and schedule.professional_id = _professional_id
  ), '[]'::jsonb);
end;
$$;

REVOKE EXECUTE ON ROUTINE public.dz23_replace_professional_schedule(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON ROUTINE public.dz23_replace_professional_schedule(uuid,uuid,jsonb) TO service_role;

COMMENT ON FUNCTION public.dz23_replace_professional_schedule(_shop_id uuid, _professional_id uuid, _days jsonb) IS 'Atomically replaces one Beauty professional schedule. Missing or cross-shop professionals return HTTP 404.';

CREATE FUNCTION public.dz23_save_beauty_professional_profile(_shop_id uuid, _professional_id uuid, _create boolean, _name text, _set_photo_url boolean, _photo_url text, _set_specialty boolean, _specialty text, _active boolean, _set_service_ids boolean, _service_ids uuid[]) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    SET lock_timeout TO '5s'
    SET statement_timeout TO '15s'
    AS $$
DECLARE
  normalized_name text := NULLIF(btrim(_name), '');
  normalized_specialty text := NULLIF(btrim(_specialty), '');
  requested_service_ids uuid[] := COALESCE(_service_ids, ARRAY[]::uuid[]);
  saved public.professionals%ROWTYPE;
  actual_service_ids uuid[];
BEGIN
  IF auth.uid() IS NULL
     OR _shop_id IS NULL
     OR _professional_id IS NULL
     OR _create IS NULL
     OR _set_photo_url IS NULL
     OR _set_specialty IS NULL
     OR _set_service_ids IS NULL THEN
    RAISE EXCEPTION 'Invalid professional profile payload' USING ERRCODE = '22023';
  END IF;
  IF (_create OR _name IS NOT NULL)
     AND (normalized_name IS NULL OR length(normalized_name) NOT BETWEEN 2 AND 200) THEN
    RAISE EXCEPTION 'Invalid professional name' USING ERRCODE = '22023';
  END IF;
  IF _set_specialty AND normalized_specialty IS NOT NULL
     AND length(normalized_specialty) > 120 THEN
    RAISE EXCEPTION 'Invalid professional specialty' USING ERRCODE = '22023';
  END IF;
  IF _set_service_ids AND (
    cardinality(requested_service_ids) > 500
    OR EXISTS (SELECT 1 FROM unnest(requested_service_ids) service_id WHERE service_id IS NULL)
    OR cardinality(requested_service_ids) <>
       (SELECT count(DISTINCT service_id) FROM unnest(requested_service_ids) service_id)
  ) THEN
    RAISE EXCEPTION 'Invalid professional service selection' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('beauty-team:' || _shop_id::text, 0));
  PERFORM 1
    FROM public.shops shop
   WHERE shop.id = _shop_id
     AND shop.business_type IN ('salao', 'estetica')
     AND shop.owner_id = auth.uid()
   FOR SHARE;
  IF NOT FOUND OR NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION 'Professional profile access forbidden' USING ERRCODE = '42501';
  END IF;

  IF _set_service_ids THEN
    PERFORM service.id
      FROM public.services service
     WHERE service.shop_id = _shop_id
       AND service.id = ANY(requested_service_ids)
     ORDER BY service.id
     FOR KEY SHARE;
    IF (SELECT count(*) FROM public.services service
         WHERE service.shop_id = _shop_id AND service.id = ANY(requested_service_ids))
       <> cardinality(requested_service_ids) THEN
      RAISE EXCEPTION 'Professional service selection unavailable' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF _create THEN
    INSERT INTO public.professionals(id, shop_id, name, photo_url, specialty, active, user_id)
    VALUES (
      _professional_id,
      _shop_id,
      normalized_name,
      CASE WHEN _set_photo_url THEN NULLIF(btrim(_photo_url), '') ELSE NULL END,
      CASE WHEN _set_specialty THEN normalized_specialty ELSE NULL END,
      COALESCE(_active, true),
      NULL
    )
    RETURNING * INTO saved;
  ELSE
    UPDATE public.professionals professional
       SET name = CASE WHEN _name IS NULL THEN professional.name ELSE normalized_name END,
           photo_url = CASE
             WHEN _set_photo_url THEN NULLIF(btrim(_photo_url), '')
             ELSE professional.photo_url
           END,
           specialty = CASE
             WHEN _set_specialty THEN normalized_specialty
             ELSE professional.specialty
           END,
           active = COALESCE(_active, professional.active)
     WHERE professional.id = _professional_id
       AND professional.shop_id = _shop_id
    RETURNING * INTO saved;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Professional not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF _set_service_ids THEN
    DELETE FROM public.professional_services link
     WHERE link.shop_id = _shop_id
       AND link.professional_id = _professional_id
       AND NOT link.service_id = ANY(requested_service_ids);
    INSERT INTO public.professional_services(shop_id, professional_id, service_id)
      SELECT _shop_id, _professional_id, service_id
        FROM unnest(requested_service_ids) service_id
      ON CONFLICT (professional_id, service_id) DO NOTHING;

    SELECT COALESCE(array_agg(link.service_id ORDER BY link.service_id), ARRAY[]::uuid[])
      INTO actual_service_ids
      FROM public.professional_services link
     WHERE link.shop_id = _shop_id
       AND link.professional_id = _professional_id;
    IF actual_service_ids IS DISTINCT FROM (
      SELECT COALESCE(array_agg(service_id ORDER BY service_id), ARRAY[]::uuid[])
        FROM unnest(requested_service_ids) service_id
    ) THEN
      RAISE EXCEPTION 'Professional services not saved in full' USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT COALESCE(array_agg(link.service_id ORDER BY link.service_id), ARRAY[]::uuid[])
      INTO actual_service_ids
      FROM public.professional_services link
     WHERE link.shop_id = _shop_id
       AND link.professional_id = _professional_id;
  END IF;

  RETURN to_jsonb(saved) || jsonb_build_object('service_ids', to_jsonb(actual_service_ids));
END;
$$;

REVOKE EXECUTE ON ROUTINE public.dz23_save_beauty_professional_profile(uuid,uuid,boolean,text,boolean,text,boolean,text,boolean,boolean,uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON ROUTINE public.dz23_save_beauty_professional_profile(uuid,uuid,boolean,text,boolean,text,boolean,text,boolean,boolean,uuid[]) TO service_role;

CREATE FUNCTION private.create_beauty_shop_with_owner(_name text, _slug text, _phone text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $_$
DECLARE
  _uid uuid := auth.uid();
  _shop_id uuid;
  _candidate text;
  _attempt integer;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  IF _name IS NULL OR length(btrim(_name)) < 2 THEN
    RAISE EXCEPTION 'invalid name' USING ERRCODE = '22023';
  END IF;
  IF _slug IS NULL OR length(_slug) NOT BETWEEN 3 AND 60
    OR _slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'invalid slug' USING ERRCODE = '22023';
  END IF;

  -- Serialize identical first-save retries without limiting shops per owner.
  PERFORM pg_advisory_xact_lock(hashtextextended('beauty-create:' || _uid::text, 0));
  FOR _attempt IN 0..4 LOOP
    _candidate := CASE WHEN _attempt = 0 THEN rtrim(left(_slug, 48), '-') ELSE
      rtrim(left(_slug, 35), '-') || '-' || left(md5(_uid::text || ':' || _slug || ':' || _attempt::text), 12) END;
    SELECT id INTO _shop_id FROM public.shops
      WHERE owner_id = _uid AND business_type = 'salao' AND slug = _candidate
        AND name = btrim(_name) AND phone IS NOT DISTINCT FROM nullif(btrim(_phone), '');
    IF _shop_id IS NOT NULL THEN
      RETURN _shop_id;
    END IF;
    INSERT INTO public.shops (
      owner_id, name, slug, phone, business_type, marketplace_visible,
      bookings_enabled, business_hours
    ) VALUES (
      _uid, btrim(_name), _candidate, nullif(btrim(_phone), ''), 'salao', false,
      false, '{}'::jsonb
    ) ON CONFLICT ((CASE WHEN business_type = 'barbearia' THEN 'BARBER' ELSE 'BEAUTY' END), slug)
      WHERE slug IS NOT NULL DO NOTHING RETURNING id INTO _shop_id;
    EXIT WHEN _shop_id IS NOT NULL;
  END LOOP;
  IF _shop_id IS NULL THEN
    RAISE EXCEPTION 'slug unavailable' USING ERRCODE = '23505';
  END IF;
  INSERT INTO public.shop_members (shop_id, user_id, role)
    VALUES (_shop_id, _uid, 'owner');
  INSERT INTO public.no_show_rules (shop_id) VALUES (_shop_id);
  INSERT INTO public.user_roles (user_id, role)
    VALUES (_uid, 'owner'::public.app_role) ON CONFLICT DO NOTHING;

  -- Closed until the owner explicitly saves their actual working hours.
  INSERT INTO public.business_hours (
    shop_id, weekday, closed, opens_at, closes_at, break_start, break_end
  ) SELECT _shop_id, day, true, NULL, NULL, NULL, NULL
    FROM generate_series(0, 6) AS day
  ON CONFLICT (shop_id, weekday) DO UPDATE SET
    closed = true, opens_at = NULL, closes_at = NULL,
    break_start = NULL, break_end = NULL;

  RETURN _shop_id;
END;
$_$;

COMMENT ON FUNCTION private.create_beauty_shop_with_owner(_name text, _slug text, _phone text) IS 'Atomically creates a DZ23 Beauty tenant and owner membership without a transient Barber tenant.';
REVOKE ALL ON FUNCTION private.create_beauty_shop_with_owner(_name text, _slug text, _phone text) FROM PUBLIC;

CREATE FUNCTION public.create_beauty_shop_with_owner(_name text, _slug text, _phone text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM auth.users AS identity
     WHERE identity.id = caller_id
       AND identity.deleted_at IS NULL
       AND (identity.banned_until IS NULL OR identity.banned_until <= statement_timestamp())
       AND (
         identity.email_confirmed_at IS NOT NULL
         OR identity.phone_confirmed_at IS NOT NULL
       )
  ) THEN
    RAISE EXCEPTION 'verified identity required' USING ERRCODE = '42501';
  END IF;

  RETURN private.create_beauty_shop_with_owner(_name, _slug, _phone);
END;
$$;

REVOKE EXECUTE ON ROUTINE public.create_beauty_shop_with_owner(text,text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON ROUTINE public.create_beauty_shop_with_owner(text,text,text) TO service_role;

COMMENT ON FUNCTION public.create_beauty_shop_with_owner(_name text, _slug text, _phone text) IS 'Creates a Beauty tenant only for the caller current verified, non-banned Auth identity.';

CREATE FUNCTION public.beauty_team_has_dependencies(_shop_id uuid, _ids uuid[]) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $_$
DECLARE dependency record; found_dependency boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.shops WHERE id=_shop_id AND owner_id=auth.uid()
      AND business_type IN ('salao','estetica')
  ) OR _ids IS NULL OR cardinality(_ids)>500 OR EXISTS (
    SELECT 1 FROM unnest(_ids) i WHERE i IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.professionals p WHERE p.id=i AND p.shop_id=_shop_id
    )
  ) THEN RAISE EXCEPTION 'Team access forbidden' USING ERRCODE='42501'; END IF;
  FOR dependency IN
    SELECT c.conrelid::regclass AS relation, a.attname AS column_name, cardinality(c.conkey) AS key_count
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
    WHERE c.contype='f' AND c.confrelid='public.professionals'::regclass
      AND c.conrelid<>'public.professional_services'::regclass
  LOOP
    IF dependency.key_count<>1 THEN
      RAISE EXCEPTION 'Unsupported team dependency' USING ERRCODE='55000';
    END IF;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I = ANY($1))',dependency.relation,dependency.column_name)
      INTO found_dependency USING _ids;
    IF found_dependency THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END;
$_$;

REVOKE EXECUTE ON ROUTINE public.beauty_team_has_dependencies(uuid,uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON ROUTINE public.beauty_team_has_dependencies(uuid,uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_beauty_onboarding(_shop_id uuid)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _shop public.shops%ROWTYPE;
  _evidence uuid;
  _completed_at timestamptz;
  _ready boolean;
  _missing text[];
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  -- Match the fixed lock order used by the Beauty onboarding writers before
  -- taking the shop row lock. This prevents completion from validating a
  -- service, professional assignment or schedule that another transaction is
  -- concurrently making non-bookable.
  PERFORM pg_advisory_xact_lock(hashtextextended('beauty-services:' || _shop_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('beauty-team:' || _shop_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('beauty-schedule:' || _shop_id::text, 0));

  SELECT s.*
    INTO _shop
    FROM public.shops AS s
   WHERE s.id = _shop_id
     AND s.owner_id = _uid
     AND s.business_type IN ('salao', 'estetica')
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'beauty shop not owned by caller' USING ERRCODE = '42501';
  END IF;

  IF length(btrim(coalesce(_shop.name, ''))) < 2
     OR nullif(btrim(coalesce(_shop.phone, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.address, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.city, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.state, '')), '') IS NULL
     OR nullif(btrim(coalesce(_shop.timezone, '')), '') IS NULL
     OR NOT coalesce(_shop.bookings_enabled, false)
     OR _shop.slug IS NULL
     OR length(_shop.slug) NOT BETWEEN 3 AND 48
     OR _shop.slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'beauty onboarding requirements are incomplete' USING ERRCODE = '22023';
  END IF;

  SELECT s.id
    INTO _evidence
    FROM public.services AS s
   WHERE s.shop_id = _shop_id
     AND s.active = true
     AND s.public_visible = true
   ORDER BY s.id
   LIMIT 1
   FOR KEY SHARE;
  IF _evidence IS NULL THEN
    RAISE EXCEPTION 'beauty onboarding requires a public active service' USING ERRCODE = '22023';
  END IF;

  _evidence := NULL;
  SELECT p.id
    INTO _evidence
    FROM public.professionals AS p
   WHERE p.shop_id = _shop_id
     AND p.active = true
   ORDER BY p.id
   LIMIT 1
   FOR KEY SHARE;
  IF _evidence IS NULL THEN
    RAISE EXCEPTION 'beauty onboarding requires an active professional' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
    FROM public.professional_services AS ps
    JOIN public.services AS s
      ON s.id = ps.service_id AND s.shop_id = ps.shop_id
    JOIN public.professionals AS p
      ON p.id = ps.professional_id AND p.shop_id = ps.shop_id
   WHERE ps.shop_id = _shop_id
     AND s.active = true
     AND s.public_visible = true
     AND p.active = true
   LIMIT 1
   FOR KEY SHARE OF ps, s, p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'beauty onboarding requires a bookable service assignment' USING ERRCODE = '22023';
  END IF;

  _evidence := NULL;
  SELECT h.id
    INTO _evidence
    FROM public.business_hours AS h
   WHERE h.shop_id = _shop_id
     AND h.closed = false
     AND h.opens_at IS NOT NULL
     AND h.closes_at IS NOT NULL
     -- F20 (3035): abertura igual ao fechamento (em minutos, fora 00:00) não é dia com expediente
     AND NOT (floor(extract(epoch FROM h.closes_at) / 60) = floor(extract(epoch FROM h.opens_at) / 60)
              AND floor(extract(epoch FROM h.closes_at) / 60) <> 0)
   ORDER BY h.id
   LIMIT 1
   FOR KEY SHARE;
  IF _evidence IS NULL THEN
    RAISE EXCEPTION 'beauty onboarding requires an open business day' USING ERRCODE = '22023';
  END IF;

  SELECT readiness.ready, readiness.missing
    INTO _ready, _missing
    FROM public.shop_ready_for_bookings(_shop_id) AS readiness;
  IF NOT coalesce(_ready, false) THEN
    RAISE EXCEPTION 'beauty onboarding requirements are incomplete: %', coalesce(_missing, ARRAY[]::text[])
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.shops AS s
     SET onboarding_completed_at = coalesce(s.onboarding_completed_at, statement_timestamp())
   WHERE s.id = _shop_id
   RETURNING s.onboarding_completed_at INTO _completed_at;

  RETURN _completed_at;
END;
$function$;

REVOKE EXECUTE ON ROUTINE public.complete_beauty_onboarding(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON ROUTINE public.complete_beauty_onboarding(uuid) TO service_role;

COMMENT ON FUNCTION public.complete_beauty_onboarding(_shop_id uuid) IS 'Atomically validates and completes Beauty onboarding for the authenticated shop owner.';

CREATE FUNCTION public.beauty_onboarding_readiness(_shop_id uuid) RETURNS TABLE(ready boolean, missing text[])
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM public.shops AS s
     WHERE s.id = _shop_id
       AND s.owner_id = _uid
       AND s.business_type IN ('salao', 'estetica')
  ) THEN
    RAISE EXCEPTION 'beauty shop not owned by caller' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT canonical.ready, canonical.missing
    FROM public.shop_ready_for_bookings(_shop_id) AS canonical;
END;
$$;

REVOKE EXECUTE ON ROUTINE public.beauty_onboarding_readiness(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON ROUTINE public.beauty_onboarding_readiness(uuid) TO service_role;

COMMENT ON FUNCTION public.beauty_onboarding_readiness(_shop_id uuid) IS 'Returns canonical booking readiness only to the authenticated primary owner of a Beauty shop.';

CREATE VIEW public.beauty_marketplace_shop_stats WITH (security_invoker='true', security_barrier='true') AS
 SELECT stats.shop_id,
    stats.slug,
    stats.avg_rating,
    stats.reviews_count
   FROM (public.marketplace_shop_stats stats
     JOIN public.shops s ON ((s.id = stats.shop_id)))
  WHERE (s.business_type = ANY (ARRAY['salao'::text, 'estetica'::text]));

GRANT ALL ON TABLE public.beauty_marketplace_shop_stats TO service_role;

CREATE VIEW public.beauty_marketplace_shops WITH (security_invoker='true', security_barrier='true') AS
 SELECT id,
    slug,
    name,
    business_type,
    logo_url,
    cover_url,
    primary_color,
    branding,
    address,
    city,
    state,
    zip,
    latitude,
    longitude,
    phone,
    whatsapp_status,
    instagram_url,
    facebook_url,
    tiktok_url,
    website_url,
    public_domain,
    business_hours,
    marketplace_premium,
    created_at,
    updated_at,
    amenities,
    payment_methods
   FROM public.marketplace_shops m
  WHERE (business_type = ANY (ARRAY['salao'::text, 'estetica'::text]));

GRANT ALL ON TABLE public.beauty_marketplace_shops TO service_role;

CREATE VIEW public.beauty_public_professionals WITH (security_invoker='true', security_barrier='true') AS
 SELECT professional.id,
    professional.shop_id,
    professional.name,
    professional.specialty,
    professional.photo_url,
    professional.active,
    professional.created_at,
    professional.updated_at
   FROM (public.public_professionals professional
     JOIN public.shops s ON ((s.id = professional.shop_id)))
  WHERE (s.business_type = ANY (ARRAY['salao'::text, 'estetica'::text]));

GRANT ALL ON TABLE public.beauty_public_professionals TO service_role;

CREATE VIEW public.beauty_public_services WITH (security_invoker='true', security_barrier='true') AS
 SELECT service.id,
    service.shop_id,
    service.name,
    service.category,
    service.price,
    service.duration_minutes,
    service.active,
    service.created_at,
    service.updated_at
   FROM (public.public_services service
     JOIN public.shops s ON ((s.id = service.shop_id)))
  WHERE (s.business_type = ANY (ARRAY['salao'::text, 'estetica'::text]));

GRANT ALL ON TABLE public.beauty_public_services TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
