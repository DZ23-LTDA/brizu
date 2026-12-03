
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS needs_owner_review BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.ensure_shop_defaults(_shop_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_services_count INT;
  v_pros_count INT;
  v_created_services INT := 0;
  v_created_pros INT := 0;
BEGIN
  IF _shop_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_shop_id');
  END IF;

  SELECT COUNT(*) INTO v_services_count
  FROM public.services
  WHERE shop_id = _shop_id AND active = true;

  IF v_services_count = 0 THEN
    INSERT INTO public.services (shop_id, name, duration_minutes, price, active)
    VALUES
      (_shop_id, 'Corte', 30, 0, true),
      (_shop_id, 'Barba', 30, 0, true);
    v_created_services := 2;
  END IF;

  SELECT COUNT(*) INTO v_pros_count
  FROM public.professionals
  WHERE shop_id = _shop_id AND active = true;

  IF v_pros_count = 0 THEN
    INSERT INTO public.professionals (shop_id, name, active)
    VALUES (_shop_id, 'Profissional da casa', true);
    v_created_pros := 1;
  END IF;

  IF v_created_services > 0 OR v_created_pros > 0 THEN
    UPDATE public.shops
      SET needs_owner_review = true
      WHERE id = _shop_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'created_services', v_created_services,
    'created_professionals', v_created_pros,
    'needs_owner_review', (v_created_services > 0 OR v_created_pros > 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_shop_defaults(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_shop_defaults(UUID) TO service_role;
