
-- Marketplace Growth Engine (FASE 114)

-- 1) Analytics events
CREATE TABLE IF NOT EXISTS public.marketplace_analytics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID REFERENCES public.shops(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'shop_view','whatsapp_click','book_click','search','booking_completed','city_view'
  )),
  city TEXT,
  state TEXT,
  service_id UUID,
  professional_id UUID,
  source TEXT,
  user_agent TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT INSERT ON public.marketplace_analytics TO anon, authenticated;
GRANT SELECT ON public.marketplace_analytics TO authenticated;
GRANT ALL ON public.marketplace_analytics TO service_role;

ALTER TABLE public.marketplace_analytics ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "MA: anyone can insert" ON public.marketplace_analytics;
CREATE POLICY "MA: anyone can insert" ON public.marketplace_analytics
  FOR INSERT TO anon, authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS "MA: shop owner read" ON public.marketplace_analytics;
CREATE POLICY "MA: shop owner read" ON public.marketplace_analytics
  FOR SELECT TO authenticated
  USING (shop_id IS NOT NULL AND is_shop_owner(shop_id, auth.uid()));

CREATE INDEX IF NOT EXISTS idx_ma_shop_created ON public.marketplace_analytics(shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ma_event_created ON public.marketplace_analytics(event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ma_city ON public.marketplace_analytics(state, city);

-- 2) Public aggregate stats view
CREATE OR REPLACE VIEW public.marketplace_shop_stats
WITH (security_invoker = true)
AS
SELECT
  s.id AS shop_id,
  s.slug,
  COALESCE(AVG(r.rating)::numeric(3,2), 0) AS avg_rating,
  COUNT(r.id)::int AS reviews_count
FROM public.shops s
LEFT JOIN public.shop_reviews r ON r.shop_id = s.id
WHERE s.marketplace_visible = true AND s.plan_status = 'active'
GROUP BY s.id, s.slug;

GRANT SELECT ON public.marketplace_shop_stats TO anon, authenticated;
