DROP POLICY IF EXISTS psc_member_write ON public.public_services_cache;
DROP POLICY IF EXISTS psc_member_update ON public.public_services_cache;
DROP POLICY IF EXISTS psc_member_delete ON public.public_services_cache;

REVOKE INSERT, UPDATE, DELETE ON public.public_services_cache FROM authenticated, anon;
GRANT ALL ON public.public_services_cache TO service_role;

CREATE POLICY psc_service_insert ON public.public_services_cache
  FOR INSERT TO service_role WITH CHECK (true);
CREATE POLICY psc_service_update ON public.public_services_cache
  FOR UPDATE TO service_role USING (true) WITH CHECK (true);
CREATE POLICY psc_service_delete ON public.public_services_cache
  FOR DELETE TO service_role USING (true);