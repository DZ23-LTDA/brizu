
DROP POLICY IF EXISTS "Shops: anon read" ON public.shops;
CREATE POLICY "Shops: public read" ON public.shops FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Prof: public read" ON public.professionals;
CREATE POLICY "Prof: public read" ON public.professionals FOR SELECT TO anon, authenticated USING (active = true);

DROP POLICY IF EXISTS "Srv: anon read" ON public.services;
CREATE POLICY "Srv: public read" ON public.services FOR SELECT TO anon, authenticated USING (active = true);

GRANT SELECT ON public.shops TO anon;
GRANT SELECT ON public.professionals TO anon;
GRANT SELECT ON public.services TO anon;
GRANT SELECT ON public.business_hours TO anon;
