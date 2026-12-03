CREATE OR REPLACE FUNCTION public.cleanup_sofia_customer_profiles()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  removed integer;
BEGIN
  DELETE FROM public.sofia_customer_profiles
   WHERE updated_at < (now() - interval '365 days');
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_sofia_customer_profiles() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_sofia_customer_profiles() TO service_role;