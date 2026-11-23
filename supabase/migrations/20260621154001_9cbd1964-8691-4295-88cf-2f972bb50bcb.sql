
DO $$
DECLARE
  _shop_id UUID := '2da4c4aa-2b18-4807-8ad5-e34575d782e9';
  _u1 UUID; _u2 UUID; _u3 UUID;
BEGIN
  SELECT id INTO _u1 FROM auth.users WHERE lower(email) = 'teste1@dz23.app' LIMIT 1;
  SELECT id INTO _u2 FROM auth.users WHERE lower(email) = 'teste2@dz23.app' LIMIT 1;
  SELECT id INTO _u3 FROM auth.users WHERE lower(email) = 'teste3@dz23.app' LIMIT 1;

  IF _u1 IS NOT NULL THEN
    INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (_shop_id, _u1, 'professional')
      ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;
    INSERT INTO public.user_roles (user_id, role) VALUES (_u1, 'professional') ON CONFLICT DO NOTHING;
    INSERT INTO public.professionals (shop_id, user_id, name, active, commission_pct)
      SELECT _shop_id, _u1, COALESCE(NULLIF(p.full_name,''), 'Profissional Teste 1'), true, 50
      FROM public.profiles p WHERE p.id = _u1
      ON CONFLICT DO NOTHING;
  END IF;

  IF _u2 IS NOT NULL THEN
    INSERT INTO public.clients (shop_id, user_id, name, phone)
      SELECT _shop_id, _u2, COALESCE(NULLIF(p.full_name,''), 'Cliente Teste 2'), COALESCE(p.phone, '+5511999990002')
      FROM public.profiles p WHERE p.id = _u2;
  END IF;

  IF _u3 IS NOT NULL THEN
    INSERT INTO public.clients (shop_id, user_id, name, phone)
      SELECT _shop_id, _u3, COALESCE(NULLIF(p.full_name,''), 'Cliente Teste 3'), COALESCE(p.phone, '+5511999990003')
      FROM public.profiles p WHERE p.id = _u3;
  END IF;
END $$;
