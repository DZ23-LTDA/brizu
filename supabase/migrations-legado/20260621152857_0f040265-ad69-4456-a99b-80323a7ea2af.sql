
DO $$
DECLARE
  _uid uuid;
  _shop uuid;
BEGIN
  SELECT id INTO _uid FROM auth.users WHERE lower(email) = 'zodyprado@gmail.com' LIMIT 1;
  IF _uid IS NULL THEN RETURN; END IF;

  SELECT id INTO _shop FROM public.shops WHERE owner_id = _uid LIMIT 1;
  IF _shop IS NULL THEN
    INSERT INTO public.shops (owner_id, name, slug)
    VALUES (_uid, 'DZ23 Beauty', 'dz23-beauty-' || substr(_uid::text, 1, 8))
    RETURNING id INTO _shop;
    INSERT INTO public.no_show_rules (shop_id) VALUES (_shop) ON CONFLICT DO NOTHING;
  END IF;

  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (_shop, _uid, 'owner')
  ON CONFLICT DO NOTHING;
END $$;
