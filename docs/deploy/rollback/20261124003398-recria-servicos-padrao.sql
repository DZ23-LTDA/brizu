-- Desfaz a 20261124003398: recria public.ensure_shop_defaults como no esquema inicial, só para o servidor. Nada
-- no app a chama; só é preciso para voltar o esquema inteiro. Nenhum dado muda.
--
-- Como rodar: psql -v ON_ERROR_STOP=1 -f <este arquivo>, como postgres.
BEGIN;

CREATE FUNCTION public.ensure_shop_defaults(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_services_count INT;
  v_pros_count INT;
  v_created_services INT := 0;
  v_created_pros INT := 0;
BEGIN
 
-- DZ23 TENANT AUTHZ (migration 241) --
IF NOT (
     coalesce(auth.role(), '') = 'service_role'
     OR session_user IN ('supabase_admin', 'postgres')
     OR (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid()))
   ) THEN
  RAISE EXCEPTION 'forbidden: caller is not a member of shop %', _shop_id USING ERRCODE = '42501';
END IF;
 IF _shop_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_shop_id');
  END IF;

  SELECT COUNT(*) INTO v_services_count
  FROM public.services WHERE shop_id = _shop_id AND active = true;

  IF v_services_count = 0 THEN
    INSERT INTO public.services (shop_id, name, duration_minutes, price, active)
    VALUES (_shop_id, 'Corte', 30, 0, true), (_shop_id, 'Barba', 30, 0, true);
    v_created_services := 2;
  END IF;

  SELECT COUNT(*) INTO v_pros_count
  FROM public.professionals WHERE shop_id = _shop_id AND active = true;

  IF v_pros_count = 0 THEN
    INSERT INTO public.professionals (shop_id, name, active)
    VALUES (_shop_id, 'Profissional da casa', true);
    v_created_pros := 1;
  END IF;

  IF v_created_services > 0 OR v_created_pros > 0 THEN
    UPDATE public.shops SET needs_owner_review = true WHERE id = _shop_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'created_services', v_created_services,
    'created_professionals', v_created_pros,
    'needs_owner_review', (v_created_services > 0 OR v_created_pros > 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_shop_defaults(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ensure_shop_defaults(uuid) TO service_role;

-- a migração volta a ficar pendente
DO $registro$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124003398';
  END IF;
END
$registro$;

COMMIT;
