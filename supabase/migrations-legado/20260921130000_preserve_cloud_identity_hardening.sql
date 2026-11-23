BEGIN;

DO $preflight$
DECLARE
  missing_object text;
BEGIN
  FOREACH missing_object IN ARRAY ARRAY[
    'auth.users',
    'public.profiles',
    'public.user_roles',
    'public.shops',
    'public.shop_members',
    'public.no_show_rules',
    'public.clients'
  ] LOOP
    IF to_regclass(missing_object) IS NULL THEN
      RAISE EXCEPTION 'identity hardening precondition failed: missing %', missing_object;
    END IF;
  END LOOP;

  IF to_regclass('public.shops_vertical_slug_key') IS NULL THEN
    RAISE EXCEPTION 'identity hardening precondition failed: missing shops_vertical_slug_key';
  END IF;

  IF to_regprocedure('public.is_shop_member(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'identity hardening precondition failed: missing is_shop_member(uuid,uuid)';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.clients_self_update_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  is_member boolean := false;
  linked_identity uuid;
BEGIN
  IF session_user IN ('service_role', 'supabase_admin', 'postgres', 'supabase_auth_admin')
     OR coalesce(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;

  NEW.shop_id := OLD.shop_id;
  linked_identity := OLD.auth_user_id;
  IF OLD.auth_user_id IS NULL AND NEW.auth_user_id = auth.uid()
     AND (OLD.user_id IS NULL OR OLD.user_id = auth.uid())
     AND EXISTS (
       SELECT 1 FROM auth.users AS identity
        WHERE identity.id = auth.uid()
          AND (
            (identity.email_confirmed_at IS NOT NULL AND lower(identity.email) = lower(OLD.email))
            OR (identity.phone_confirmed_at IS NOT NULL
                AND regexp_replace(coalesce(identity.phone, ''), '[^0-9]', '', 'g') <> ''
                AND regexp_replace(identity.phone, '[^0-9]', '', 'g')
                    = regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g'))
          )
     ) THEN
    linked_identity := NEW.auth_user_id;
  END IF;
  NEW.user_id := OLD.user_id;
  NEW.auth_user_id := linked_identity;
  BEGIN
    is_member := public.is_shop_member(OLD.shop_id, auth.uid());
  EXCEPTION WHEN OTHERS THEN
    is_member := false;
  END;
  IF is_member THEN RETURN NEW; END IF;

  NEW.loyalty_points := OLD.loyalty_points;
  NEW.cashback_balance := OLD.cashback_balance;
  NEW.reliability_score := OLD.reliability_score;
  NEW.total_no_shows := OLD.total_no_shows;
  NEW.total_completed := OLD.total_completed;
  NEW.total_canceled := OLD.total_canceled;
  NEW.stripe_customer_id := OLD.stripe_customer_id;
  NEW.default_payment_method_id := OLD.default_payment_method_id;
  NEW.preferred_professional_id := OLD.preferred_professional_id;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  user_phone text;
  signup_flow text;
  shop_name text;
  shop_slug text;
  shop_phone text;
  created_shop_id uuid;
  conflict_constraint text;
  attempt integer;
BEGIN
  user_phone := NEW.raw_user_meta_data ->> 'phone';
  signup_flow := lower(coalesce(NEW.raw_user_meta_data ->> 'flow', 'customer'));
  shop_name := NEW.raw_user_meta_data ->> 'shop_name';
  shop_slug := NEW.raw_user_meta_data ->> 'shop_slug';
  shop_phone := coalesce(NEW.raw_user_meta_data ->> 'shop_phone', user_phone);

  INSERT INTO public.profiles (id, full_name, phone, avatar_url)
  VALUES (NEW.id,
    coalesce(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name', ''),
    user_phone, NEW.raw_user_meta_data ->> 'avatar_url')
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, 'user') ON CONFLICT DO NOTHING;

  IF signup_flow = 'owner' AND shop_name IS NOT NULL AND length(trim(shop_name)) > 0 THEN
    IF shop_slug IS NULL OR length(trim(shop_slug)) = 0 THEN
      shop_slug := trim(both '-' from regexp_replace(lower(shop_name), '[^a-z0-9]+', '-', 'g'));
    END IF;
    IF coalesce(shop_slug, '') = '' THEN shop_slug := 'loja-' || substr(NEW.id::text, 1, 8); END IF;
    FOR attempt IN 1..5 LOOP
      BEGIN
        INSERT INTO public.shops (owner_id, name, slug, phone)
        VALUES (NEW.id, shop_name, shop_slug, shop_phone) RETURNING id INTO created_shop_id;
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS conflict_constraint = CONSTRAINT_NAME;
        IF conflict_constraint <> 'shops_vertical_slug_key' THEN RAISE; END IF;
        shop_slug := shop_slug || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
      END;
    END LOOP;
    IF created_shop_id IS NULL THEN
      RAISE EXCEPTION 'Unable to allocate a unique shop identifier' USING ERRCODE = '23505';
    END IF;
    INSERT INTO public.shop_members (shop_id, user_id, role)
    VALUES (created_shop_id, NEW.id, 'owner') ON CONFLICT DO NOTHING;
    INSERT INTO public.no_show_rules (shop_id)
    VALUES (created_shop_id) ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'owner'::public.app_role) ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'customer'::public.app_role) ON CONFLICT DO NOTHING;
  END IF;

  -- Platform administration is provisioned separately after verified identity.
  PERFORM public.link_clients_to_auth_user(NEW.id, NULL, NULL);
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.link_clients_to_auth_user(_user_id uuid, _email text, _phone text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  verified_email text;
  verified_phone text;
  affected integer;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    IF _user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Only the authenticated identity may be linked'
        USING ERRCODE = '42501';
    END IF;
  ELSIF session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
        AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Authenticated identity required' USING ERRCODE = '42501';
  END IF;

  SELECT CASE WHEN u.email_confirmed_at IS NOT NULL THEN lower(u.email) END,
         CASE WHEN u.phone_confirmed_at IS NOT NULL THEN u.phone END
    INTO verified_email, verified_phone
    FROM auth.users AS u WHERE u.id = _user_id;
  IF verified_email IS NULL AND verified_phone IS NULL THEN RETURN 0; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('dz23-client-link:' || _user_id::text, 0));
  WITH candidates AS (
    SELECT c.id, count(*) OVER (PARTITION BY c.shop_id) AS matches_in_shop
    FROM public.clients AS c
    WHERE c.auth_user_id IS NULL
     AND (c.user_id IS NULL OR c.user_id = _user_id)
     AND (
       (verified_email IS NOT NULL AND lower(c.email) = verified_email)
       OR (
         verified_phone IS NOT NULL
         AND regexp_replace(verified_phone, '[^0-9]', '', 'g') <> ''
         AND regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g')
             = regexp_replace(verified_phone, '[^0-9]', '', 'g')
       )
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.clients AS existing
        WHERE existing.shop_id = c.shop_id AND existing.auth_user_id = _user_id
     )
  )
  UPDATE public.clients AS c
     SET auth_user_id = _user_id, updated_at = now()
    FROM candidates AS candidate
   WHERE candidate.id = c.id AND candidate.matches_in_shop = 1
     AND c.auth_user_id IS NULL
     AND (c.user_id IS NULL OR c.user_id = _user_id)
     AND (
       (verified_email IS NOT NULL AND lower(c.email) = verified_email)
       OR (verified_phone IS NOT NULL
           AND regexp_replace(verified_phone, '[^0-9]', '', 'g') <> ''
           AND regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g')
               = regexp_replace(verified_phone, '[^0-9]', '', 'g'))
     );
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$function$;

CREATE OR REPLACE FUNCTION public.link_newly_verified_auth_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF (OLD.email_confirmed_at IS NULL AND NEW.email_confirmed_at IS NOT NULL)
     OR (OLD.phone_confirmed_at IS NULL AND NEW.phone_confirmed_at IS NOT NULL) THEN
    PERFORM public.link_clients_to_auth_user(NEW.id, NULL, NULL);
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.clients_self_update_guard() OWNER TO postgres;
ALTER FUNCTION public.handle_new_user() OWNER TO postgres;
ALTER FUNCTION public.link_clients_to_auth_user(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION public.link_newly_verified_auth_user() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.clients_self_update_guard()
  FROM PUBLIC, anon, authenticated, service_role, supabase_admin, supabase_auth_admin;
REVOKE ALL ON FUNCTION public.handle_new_user()
  FROM PUBLIC, anon, authenticated, service_role, supabase_admin, supabase_auth_admin;
REVOKE ALL ON FUNCTION public.link_clients_to_auth_user(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role, supabase_admin, supabase_auth_admin;
REVOKE ALL ON FUNCTION public.link_newly_verified_auth_user()
  FROM PUBLIC, anon, authenticated, service_role, supabase_admin, supabase_auth_admin;

GRANT EXECUTE ON FUNCTION public.link_clients_to_auth_user(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.link_newly_verified_auth_user() TO service_role;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

DROP TRIGGER IF EXISTS dz23_identity_verified ON auth.users;
CREATE TRIGGER dz23_identity_verified
AFTER UPDATE OF email_confirmed_at, phone_confirmed_at ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.link_newly_verified_auth_user();

COMMIT;
