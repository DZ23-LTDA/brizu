
-- P2: adicionar 'reception' ao enum global e ao enum de equipe
ALTER TYPE public.app_role     ADD VALUE IF NOT EXISTS 'reception';
ALTER TYPE public.member_role  ADD VALUE IF NOT EXISTS 'manager';
ALTER TYPE public.member_role  ADD VALUE IF NOT EXISTS 'reception';

-- P1: create_shop_with_owner também grava role global 'owner'
CREATE OR REPLACE FUNCTION public.create_shop_with_owner(
  _name TEXT, _slug TEXT, _phone TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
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

  RETURN _shop_id;
END;
$$;

-- P4: vincular auth.users ↔ public.clients
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS auth_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS clients_auth_user_idx ON public.clients(auth_user_id);

CREATE UNIQUE INDEX IF NOT EXISTS clients_shop_auth_user_uniq
  ON public.clients(shop_id, auth_user_id) WHERE auth_user_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.link_clients_to_auth_user(
  _user_id UUID, _email TEXT, _phone TEXT
) RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _n INT;
BEGIN
  UPDATE public.clients c
     SET auth_user_id = _user_id, updated_at = now()
   WHERE c.auth_user_id IS NULL
     AND (
       (_email IS NOT NULL AND lower(c.email) = lower(_email))
       OR (_phone IS NOT NULL AND regexp_replace(coalesce(c.phone,''),'\D','','g')
            = regexp_replace(coalesce(_phone,''),'\D','','g')
           AND coalesce(_phone,'') <> '')
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.clients c2
        WHERE c2.shop_id = c.shop_id AND c2.auth_user_id = _user_id
     );
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.link_clients_to_auth_user(uuid,text,text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _phone TEXT;
BEGIN
  _phone := NEW.raw_user_meta_data ->> 'phone';

  INSERT INTO public.profiles (id, full_name, phone, avatar_url)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name', ''),
    _phone,
    NEW.raw_user_meta_data ->> 'avatar_url'
  ) ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'user') ON CONFLICT DO NOTHING;
  INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'customer') ON CONFLICT DO NOTHING;

  IF lower(NEW.email) = 'zodyprado@gmail.com' THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'super_admin') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'owner') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'admin') ON CONFLICT DO NOTHING;
  END IF;

  PERFORM public.link_clients_to_auth_user(NEW.id, NEW.email, _phone);

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.link_my_client_records()
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid UUID := auth.uid(); _email TEXT; _phone TEXT;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT email INTO _email FROM auth.users WHERE id = _uid;
  SELECT phone INTO _phone FROM public.profiles WHERE id = _uid;
  RETURN public.link_clients_to_auth_user(_uid, _email, _phone);
END;
$$;

GRANT EXECUTE ON FUNCTION public.link_my_client_records() TO authenticated;
