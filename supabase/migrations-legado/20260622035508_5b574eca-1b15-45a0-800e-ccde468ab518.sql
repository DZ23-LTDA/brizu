-- Tighten public INSERT policies that used WITH CHECK (true)
-- marketplace_leads: only allow inserts referencing a real shop
DROP POLICY IF EXISTS "leads: anyone can insert" ON public.marketplace_leads;
CREATE POLICY "leads: anyone can insert" ON public.marketplace_leads
  FOR INSERT TO anon, authenticated
  WITH CHECK (
    shop_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.shops s WHERE s.id = marketplace_leads.shop_id)
  );

-- marketplace_analytics: same — gate by valid shop
DROP POLICY IF EXISTS "MA: anyone can insert" ON public.marketplace_analytics;
CREATE POLICY "MA: anyone can insert" ON public.marketplace_analytics
  FOR INSERT TO anon, authenticated
  WITH CHECK (
    shop_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.shops s WHERE s.id = marketplace_analytics.shop_id)
  );