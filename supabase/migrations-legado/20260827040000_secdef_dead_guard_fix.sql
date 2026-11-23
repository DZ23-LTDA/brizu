-- P0 (cross-tenant WRITE): a guarda de tenant da migration quest241 nunca dispara.
--
--   IF coalesce(auth.role(),'') <> 'service_role'
--      AND current_user NOT IN ('service_role','supabase_admin','postgres')   <-- SEMPRE FALSO
--      AND NOT (...is_shop_member...) THEN RAISE EXCEPTION
--
-- Dentro de uma função SECURITY DEFINER de dono `supabase_admin`, `current_user`
-- é SEMPRE 'supabase_admin'. Como os termos estão em AND, a condição inteira é
-- sempre FALSA e a exceção nunca é levantada: is_shop_member jamais é consultado.
--
-- PROVA (reproduzida em 2026-08-26, em transação revertida): o dono da loja
-- 2da4c4aa (DZ23 Beauty), que NÃO é membro da loja 95278d1d (DZ23 Barber Demo),
-- chamou seed_default_business_hours('95278d1d...') e gravou 7 linhas de
-- business_hours na loja alheia. ensure_shop_defaults respondeu ok:true.
--
-- Correção: trocar o discriminante quebrado (`current_user`) por `session_user`,
-- que é o papel REAL da conexão — 'authenticator' no PostgREST e
-- 'supabase_admin'/'postgres' apenas em sessão direta (migrations, cron, psql) —
-- e inverter a lógica para uma allowlist explícita.
--
-- Compatibilidade preservada: create_shop_with_owner/create_beauty_shop_with_owner
-- inserem shop_members ANTES de chamar seed_default_business_hours, então o
-- chamador legítimo continua passando por is_shop_member.
-- Reversível: reaplicar as definições anteriores (guardadas na migration quest241).

CREATE OR REPLACE FUNCTION public.ensure_shop_defaults(_shop_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$


;

CREATE OR REPLACE FUNCTION public.seed_default_business_hours(_shop_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
 
-- DZ23 TENANT AUTHZ (migration 241) --
IF NOT (
     coalesce(auth.role(), '') = 'service_role'
     OR session_user IN ('supabase_admin', 'postgres')
     OR (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid()))
   ) THEN
  RAISE EXCEPTION 'forbidden: caller is not a member of shop %', _shop_id USING ERRCODE = '42501';
END IF;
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
$function$


;

CREATE OR REPLACE FUNCTION public.consume_package_session(_client_package_id uuid)
 RETURNS TABLE(ok boolean, sessions_left integer, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _row public.client_packages%ROWTYPE;
BEGIN
 
-- DZ23 TENANT AUTHZ (migration 241) --
IF NOT (
     coalesce(auth.role(), '') = 'service_role'
     OR session_user IN ('supabase_admin', 'postgres')
     OR EXISTS (
     SELECT 1 FROM public.client_packages cp
      WHERE cp.id = _client_package_id
        AND auth.uid() IS NOT NULL
        AND public.is_shop_member(cp.shop_id, auth.uid())
   )
   ) THEN
  RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
END IF;
 SELECT * INTO _row FROM public.client_packages WHERE id = _client_package_id FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT false, 0, 'not_found'::text; RETURN; END IF;
  IF _row.status <> 'active' THEN RETURN QUERY SELECT false, 0, 'not_active'::text; RETURN; END IF;
  IF _row.expires_at IS NOT NULL AND _row.expires_at < now() THEN
    UPDATE public.client_packages SET status = 'expired' WHERE id = _client_package_id;
    RETURN QUERY SELECT false, 0, 'expired'::text; RETURN;
  END IF;
  IF _row.sessions_used >= _row.total_sessions THEN
    UPDATE public.client_packages SET status = 'depleted' WHERE id = _client_package_id AND status = 'active';
    RETURN QUERY SELECT false, 0, 'depleted'::text; RETURN;
  END IF;
  UPDATE public.client_packages
    SET sessions_used = sessions_used + 1,
        status = CASE WHEN sessions_used + 1 >= total_sessions THEN 'depleted' ELSE status END
    WHERE id = _client_package_id;
  RETURN QUERY SELECT true, (_row.total_sessions - _row.sessions_used - 1), NULL::text;
END;
$function$


;

