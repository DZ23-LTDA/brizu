
-- Revoke column-level SELECT on commission_pct from non-owner roles
REVOKE SELECT (commission_pct) ON public.professionals FROM authenticated, anon;
REVOKE SELECT (commission_pct) ON public.services FROM authenticated, anon;

-- SECURITY DEFINER RPCs return full row (incl. commission_pct) only to shop owners
CREATE OR REPLACE FUNCTION public.list_professionals_admin(_shop_id uuid)
RETURNS SETOF public.professionals
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_shop_owner(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  RETURN QUERY
    SELECT p.* FROM public.professionals p
    WHERE p.shop_id = _shop_id
    ORDER BY p.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_services_admin(_shop_id uuid)
RETURNS SETOF public.services
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_shop_owner(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  RETURN QUERY
    SELECT s.* FROM public.services s
    WHERE s.shop_id = _shop_id
    ORDER BY s.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_professionals_admin(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_services_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_professionals_admin(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_services_admin(uuid) TO authenticated;
