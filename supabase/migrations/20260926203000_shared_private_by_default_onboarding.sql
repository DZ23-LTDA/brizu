BEGIN;

ALTER TABLE public.shops
  ALTER COLUMN marketplace_visible SET DEFAULT false,
  ALTER COLUMN bookings_enabled SET DEFAULT false;

CREATE OR REPLACE FUNCTION public.create_shop_with_owner(
  _name text,
  _slug text,
  _phone text DEFAULT NULL::text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
     OR _slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  THEN
    RAISE EXCEPTION 'invalid slug' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('barber-create:' || _uid::text, 0)
  );

  FOR _attempt IN 0..4 LOOP
    _candidate := CASE
      WHEN _attempt = 0 THEN rtrim(left(_slug, 48), '-')
      ELSE rtrim(left(_slug, 35), '-') || '-' ||
        left(md5(_uid::text || ':' || _slug || ':' || _attempt::text), 12)
    END;

    SELECT shop.id
      INTO _shop_id
      FROM public.shops shop
     WHERE shop.owner_id = _uid
       AND shop.business_type = 'barbearia'
       AND shop.slug = _candidate
       AND shop.name = btrim(_name)
       AND shop.phone IS NOT DISTINCT FROM nullif(btrim(_phone), '');

    IF _shop_id IS NOT NULL THEN
      RETURN _shop_id;
    END IF;

    INSERT INTO public.shops (
      owner_id,
      name,
      slug,
      phone,
      business_type,
      marketplace_visible,
      bookings_enabled,
      business_hours
    ) VALUES (
      _uid,
      btrim(_name),
      _candidate,
      nullif(btrim(_phone), ''),
      'barbearia',
      false,
      false,
      '{}'::jsonb
    )
    ON CONFLICT (
      (CASE WHEN business_type = 'barbearia' THEN 'BARBER' ELSE 'BEAUTY' END),
      slug
    ) WHERE slug IS NOT NULL
    DO NOTHING
    RETURNING id INTO _shop_id;

    EXIT WHEN _shop_id IS NOT NULL;
  END LOOP;

  IF _shop_id IS NULL THEN
    RAISE EXCEPTION 'slug unavailable' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (_shop_id, _uid, 'owner');

  INSERT INTO public.no_show_rules (shop_id)
  VALUES (_shop_id);

  INSERT INTO public.user_roles (user_id, role)
  VALUES (_uid, 'owner'::public.app_role)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.business_hours (
    shop_id,
    weekday,
    closed,
    opens_at,
    closes_at,
    break_start,
    break_end
  )
  SELECT _shop_id, weekday, true, NULL, NULL, NULL, NULL
  FROM generate_series(0, 6) AS weekday
  ON CONFLICT (shop_id, weekday) DO UPDATE SET
    closed = true,
    opens_at = NULL,
    closes_at = NULL,
    break_start = NULL,
    break_end = NULL;

  RETURN _shop_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_shop_with_owner(text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_shop_with_owner(text, text, text)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.create_shop_with_owner(text, text, text) IS
  'Creates an idempotent Barber tenant privately with bookings disabled until explicit owner configuration.';

CREATE OR REPLACE VIEW public.marketplace_shops
WITH (security_invoker = false, security_barrier = true) AS
SELECT
  shop.id,
  shop.slug,
  shop.name,
  shop.business_type,
  shop.logo_url,
  shop.cover_url,
  shop.primary_color,
  NULL::jsonb AS branding,
  shop.address,
  shop.city,
  shop.state,
  shop.zip,
  shop.latitude,
  shop.longitude,
  shop.phone,
  NULL::text AS whatsapp_status,
  shop.instagram_url,
  shop.facebook_url,
  shop.tiktok_url,
  shop.website_url,
  shop.public_domain,
  shop.business_hours,
  shop.marketplace_premium,
  NULL::timestamptz AS created_at,
  shop.updated_at,
  shop.amenities,
  shop.payment_methods,
  shop.description
FROM public.shops shop
WHERE shop.marketplace_visible = true
  AND shop.plan_status = 'active';

REVOKE ALL PRIVILEGES ON TABLE public.marketplace_shops
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.marketplace_shops
  TO anon, authenticated, service_role;

DO $assertions$
DECLARE
  function_definition text;
BEGIN
  IF (
    SELECT pg_catalog.pg_get_expr(default_value.adbin, default_value.adrelid)
    FROM pg_catalog.pg_attrdef default_value
    JOIN pg_catalog.pg_attribute attribute
      ON attribute.attrelid = default_value.adrelid
     AND attribute.attnum = default_value.adnum
    WHERE default_value.adrelid = 'public.shops'::regclass
      AND attribute.attname = 'marketplace_visible'
  ) IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'marketplace_visible must default to false';
  END IF;

  IF (
    SELECT pg_catalog.pg_get_expr(default_value.adbin, default_value.adrelid)
    FROM pg_catalog.pg_attrdef default_value
    JOIN pg_catalog.pg_attribute attribute
      ON attribute.attrelid = default_value.adrelid
     AND attribute.attnum = default_value.adnum
    WHERE default_value.adrelid = 'public.shops'::regclass
      AND attribute.attname = 'bookings_enabled'
  ) IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'bookings_enabled must default to false';
  END IF;

  IF has_function_privilege(
       'anon', 'public.create_shop_with_owner(text,text,text)', 'EXECUTE'
     )
     OR NOT has_function_privilege(
       'authenticated', 'public.create_shop_with_owner(text,text,text)', 'EXECUTE'
     )
     OR NOT has_function_privilege(
       'service_role', 'public.create_shop_with_owner(text,text,text)', 'EXECUTE'
     )
  THEN
    RAISE EXCEPTION 'create_shop_with_owner ACL mismatch';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(routine.oid)
    INTO function_definition
    FROM pg_catalog.pg_proc routine
    JOIN pg_catalog.pg_namespace namespace
      ON namespace.oid = routine.pronamespace
   WHERE namespace.nspname = 'public'
     AND routine.proname = 'create_shop_with_owner'
     AND pg_catalog.pg_get_function_identity_arguments(routine.oid) =
       '_name text, _slug text, _phone text';

  IF function_definition IS NULL
     OR position('marketplace_visible' IN function_definition) = 0
     OR position('bookings_enabled' IN function_definition) = 0
     OR position('barber-create:' IN function_definition) = 0
  THEN
    RAISE EXCEPTION 'create_shop_with_owner hardening mismatch';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.marketplace_shops
    WHERE branding IS NOT NULL
       OR whatsapp_status IS NOT NULL
       OR created_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'technical marketplace metadata leaked';
  END IF;
END;
$assertions$;

COMMIT;
