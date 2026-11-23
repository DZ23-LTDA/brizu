-- Public read of ACTIVE professionals/services (already exposed via the public_* views)
CREATE POLICY "Pro: public reads active" ON public.professionals
  FOR SELECT TO anon, authenticated USING (active = true);

CREATE POLICY "Srv: public reads active" ON public.services
  FOR SELECT TO anon, authenticated USING (active = true);

GRANT SELECT ON public.professionals TO anon;
GRANT SELECT ON public.services TO anon;

-- Views now run with the querying user's permissions (RLS applies)
ALTER VIEW public.public_professionals SET (security_invoker = on);
ALTER VIEW public.public_services SET (security_invoker = on);