
-- Hide professionals.user_id from authenticated/anon to prevent member-to-member account enumeration.
-- Provide a SECURITY DEFINER RPC for legitimate self-lookups.

CREATE OR REPLACE FUNCTION public.my_professional_records()
RETURNS TABLE (id uuid, shop_id uuid, active boolean, name text, specialty text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id, p.shop_id, p.active, p.name, p.specialty
  FROM public.professionals p
  WHERE p.user_id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.my_professional_records() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.my_professional_records() TO authenticated;

-- Column-level revoke: user_id no longer readable via PostgREST for normal clients.
REVOKE SELECT (user_id) ON public.professionals FROM authenticated;
REVOKE SELECT (user_id) ON public.professionals FROM anon;
