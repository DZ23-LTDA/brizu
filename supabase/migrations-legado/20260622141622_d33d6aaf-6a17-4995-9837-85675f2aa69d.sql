
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _phone TEXT;
  _flow  TEXT;
  _shop_name TEXT;
  _shop_slug TEXT;
  _shop_phone TEXT;
  _shop_id UUID;
BEGIN
  _phone      := NEW.raw_user_meta_data ->> 'phone';
  _flow       := lower(coalesce(NEW.raw_user_meta_data ->> 'flow', 'customer'));
  _shop_name  := NEW.raw_user_meta_data ->> 'shop_name';
  _shop_slug  := NEW.raw_user_meta_data ->> 'shop_slug';
  _shop_phone := coalesce(NEW.raw_user_meta_data ->> 'shop_phone', _phone);

  INSERT INTO public.profiles (id, full_name, phone, avatar_url)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name', ''),
    _phone,
    NEW.raw_user_meta_data ->> 'avatar_url'
  ) ON CONFLICT (id) DO NOTHING;

  -- Base role always present
  INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'user') ON CONFLICT DO NOTHING;

  IF _flow = 'owner' AND _shop_name IS NOT NULL AND length(trim(_shop_name)) > 0 THEN
    -- Resolve a unique slug
    IF _shop_slug IS NULL OR length(trim(_shop_slug)) = 0 THEN
      _shop_slug := regexp_replace(lower(_shop_name), '[^a-z0-9]+', '-', 'g');
      _shop_slug := trim(both '-' from _shop_slug);
    END IF;
    WHILE EXISTS (SELECT 1 FROM public.shops WHERE slug = _shop_slug) LOOP
      _shop_slug := _shop_slug || '-' || substr(md5(random()::text), 1, 4);
    END LOOP;

    INSERT INTO public.shops (owner_id, name, slug, phone)
    VALUES (NEW.id, _shop_name, _shop_slug, _shop_phone)
    RETURNING id INTO _shop_id;

    INSERT INTO public.shop_members (shop_id, user_id, role)
    VALUES (_shop_id, NEW.id, 'owner')
    ON CONFLICT DO NOTHING;

    INSERT INTO public.no_show_rules (shop_id) VALUES (_shop_id)
    ON CONFLICT DO NOTHING;

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'owner'::public.app_role)
    ON CONFLICT DO NOTHING;
  ELSE
    -- Customer flow (default)
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'customer'::public.app_role)
    ON CONFLICT DO NOTHING;
  END IF;

  IF lower(NEW.email) = 'zodyprado@gmail.com' THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'super_admin') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'owner') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'admin') ON CONFLICT DO NOTHING;
  END IF;

  PERFORM public.link_clients_to_auth_user(NEW.id, NEW.email, _phone);

  RETURN NEW;
END;
$function$;
