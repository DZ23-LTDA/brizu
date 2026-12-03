-- Reusable helper to seed default business hours for a shop
CREATE OR REPLACE FUNCTION public.seed_default_business_hours(_shop_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- weekday convention: 0=domingo .. 6=sábado (matches availability.server.ts DAY_KEYS)
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  VALUES
    (_shop_id, 0, '09:00', '13:00', true),
    (_shop_id, 1, '09:00', '19:00', false),
    (_shop_id, 2, '09:00', '19:00', false),
    (_shop_id, 3, '09:00', '19:00', false),
    (_shop_id, 4, '09:00', '19:00', false),
    (_shop_id, 5, '09:00', '19:00', false),
    (_shop_id, 6, '09:00', '18:00', false)
  ON CONFLICT DO NOTHING;
END;
$$;

GRANT EXECUTE ON FUNCTION public.seed_default_business_hours(uuid) TO authenticated, service_role;

-- Patch create_shop_with_owner to call the seeder
CREATE OR REPLACE FUNCTION public.create_shop_with_owner(_name text, _slug text, _phone text DEFAULT NULL::text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _shop_id UUID; _uid UUID := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;

  INSERT INTO public.shops (owner_id, name, slug, phone)
  VALUES (_uid, _name, _slug, _phone) RETURNING id INTO _shop_id;

  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (_shop_id, _uid, 'owner');

  INSERT INTO public.no_show_rules (shop_id) VALUES (_shop_id);

  INSERT INTO public.user_roles (user_id, role)
  VALUES (_uid, 'owner'::public.app_role)
  ON CONFLICT DO NOTHING;

  PERFORM public.seed_default_business_hours(_shop_id);

  RETURN _shop_id;
END;
$$;

-- Backfill: any existing shop without rows in business_hours gets the default
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT s.id FROM public.shops s
    LEFT JOIN public.business_hours bh ON bh.shop_id = s.id
    WHERE bh.shop_id IS NULL
    GROUP BY s.id
  LOOP
    PERFORM public.seed_default_business_hours(r.id);
  END LOOP;
END $$;