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
CREATE OR REPLACE VIEW public.marketplace_top_services
WITH (security_invoker = true)
AS
SELECT
  s.id AS service_id,
  s.shop_id,
  s.name,
  s.price,
  s.duration_minutes,
  s.category,
  COALESCE(COUNT(a.id), 0)::int AS bookings_count
FROM public.services s
JOIN public.shops sh ON sh.id = s.shop_id
LEFT JOIN public.appointments a
  ON a.service_id = s.id
 AND a.created_at >= now() - interval '90 days'
 AND a.status IN ('confirmed','completed','pending')
WHERE s.active = true
  AND sh.marketplace_visible = true
  AND sh.plan_status = 'active'
GROUP BY s.id, s.shop_id, s.name, s.price, s.duration_minutes, s.category;
GRANT SELECT ON public.marketplace_top_services TO anon, authenticated;
CREATE OR REPLACE VIEW public.marketplace_top_professionals
WITH (security_invoker = true)
AS
SELECT
  p.id AS professional_id,
  p.shop_id,
  p.name,
  p.photo_url,
  p.specialty,
  COALESCE(COUNT(a.id), 0)::int AS bookings_count
FROM public.professionals p
JOIN public.shops sh ON sh.id = p.shop_id
LEFT JOIN public.appointments a
  ON a.professional_id = p.id
 AND a.created_at >= now() - interval '90 days'
 AND a.status IN ('confirmed','completed','pending')
WHERE p.active = true
  AND sh.marketplace_visible = true
  AND sh.plan_status = 'active'
GROUP BY p.id, p.shop_id, p.name, p.photo_url, p.specialty;
GRANT SELECT ON public.marketplace_top_professionals TO anon, authenticated;
DROP POLICY IF EXISTS "Pro can view own calendar tokens" ON public.professional_calendar_tokens;
DROP POLICY IF EXISTS "Pro can delete own calendar tokens" ON public.professional_calendar_tokens;
DROP POLICY IF EXISTS "pct_select_scoped" ON public.professional_calendar_tokens;
CREATE POLICY "pct_select_scoped"
ON public.professional_calendar_tokens
FOR SELECT TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.professionals p
    WHERE p.id = professional_calendar_tokens.professional_id
      AND (
        p.user_id = auth.uid()
        OR public.is_shop_member(p.shop_id, auth.uid())
        OR public.has_role(auth.uid(), 'super_admin'::app_role)
      )
  )
);
DROP POLICY IF EXISTS "pct_modify_scoped" ON public.professional_calendar_tokens;
CREATE POLICY "pct_modify_scoped"
ON public.professional_calendar_tokens
FOR ALL TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.professionals p
    WHERE p.id = professional_calendar_tokens.professional_id
      AND (
        p.user_id = auth.uid()
        OR public.is_shop_member(p.shop_id, auth.uid())
        OR public.has_role(auth.uid(), 'super_admin'::app_role)
      )
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1 FROM public.professionals p
    WHERE p.id = professional_calendar_tokens.professional_id
      AND (
        p.user_id = auth.uid()
        OR public.is_shop_member(p.shop_id, auth.uid())
        OR public.has_role(auth.uid(), 'super_admin'::app_role)
      )
  )
);
CREATE INDEX IF NOT EXISTS idx_appointments_shop_starts
  ON public.appointments (shop_id, starts_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_reviews_shop_created
  ON public.shop_reviews (shop_id, created_at DESC);
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS marketplace_premium BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS marketplace_premium_until TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_shops_premium ON public.shops (marketplace_premium) WHERE marketplace_premium = true;
DROP VIEW IF EXISTS public.marketplace_ranking;
CREATE VIEW public.marketplace_ranking
WITH (security_invoker=true) AS
WITH stats AS (
  SELECT shop_id, avg_rating, reviews_count FROM public.marketplace_shop_stats
), base AS (
  SELECT
    s.id AS shop_id,
    s.name, s.slug, s.city,
    s.state AS uf,
    s.cover_url, s.logo_url,
    s.marketplace_premium,
    COALESCE(st.avg_rating, 0)::numeric AS avg_rating,
    COALESCE(st.reviews_count, 0)::int AS reviews_count,
    (SELECT count(*) FROM public.marketplace_analytics ma
       WHERE ma.shop_id = s.id AND ma.event_type = 'shop_view'
         AND ma.created_at > now() - interval '30 days') AS views_30d,
    (SELECT count(*) FROM public.marketplace_analytics ma
       WHERE ma.shop_id = s.id AND ma.event_type IN ('book_click','booking_completed')
         AND ma.created_at > now() - interval '30 days') AS conversions_30d,
    (SELECT count(*) FROM public.appointments a
       WHERE a.shop_id = s.id AND a.starts_at > now() - interval '30 days'
         AND a.status NOT IN ('canceled','no_show')) AS bookings_30d,
    (
      (CASE WHEN s.logo_url IS NOT NULL THEN 1 ELSE 0 END +
       CASE WHEN s.cover_url IS NOT NULL THEN 1 ELSE 0 END +
       CASE WHEN s.phone IS NOT NULL THEN 1 ELSE 0 END +
       CASE WHEN s.address IS NOT NULL THEN 1 ELSE 0 END +
       CASE WHEN s.business_hours IS NOT NULL THEN 1 ELSE 0 END
      )::numeric / 5
    ) AS profile_completeness,
    (SELECT count(*) FROM public.appointments a
       WHERE a.shop_id = s.id AND a.created_at > now() - interval '7 days') AS activity_7d
  FROM public.shops s
  LEFT JOIN stats st ON st.shop_id = s.id
  WHERE COALESCE(s.marketplace_visible, true) = true
)
SELECT
  shop_id, name, slug, city, uf, cover_url, logo_url, marketplace_premium,
  avg_rating, reviews_count, views_30d, conversions_30d, bookings_30d,
  profile_completeness, activity_7d,
  ROUND((
    (LEAST(avg_rating, 5) / 5.0) * 40 +
    (LEAST(conversions_30d, 50)::numeric / 50.0) * 20 +
    (LEAST(bookings_30d, 100)::numeric / 100.0) * 20 +
    profile_completeness * 10 +
    (LEAST(activity_7d, 20)::numeric / 20.0) * 10
  )::numeric, 2) AS score
FROM base;
GRANT SELECT ON public.marketplace_ranking TO anon, authenticated;
CREATE TABLE IF NOT EXISTS public.marketplace_leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'marketplace',
  city TEXT,
  service_id UUID REFERENCES public.services(id) ON DELETE SET NULL,
  professional_id UUID REFERENCES public.professionals(id) ON DELETE SET NULL,
  session_id TEXT,
  client_id UUID REFERENCES public.clients(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'cold' CHECK (status IN ('cold','warm','hot','converted','lost')),
  score INT NOT NULL DEFAULT 0,
  utm JSONB,
  metadata JSONB,
  converted_appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_marketplace_leads_shop_created ON public.marketplace_leads (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_marketplace_leads_status ON public.marketplace_leads (shop_id, status);
GRANT SELECT, INSERT, UPDATE ON public.marketplace_leads TO authenticated;
GRANT INSERT ON public.marketplace_leads TO anon;
GRANT ALL ON public.marketplace_leads TO service_role;
ALTER TABLE public.marketplace_leads ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "leads: anyone can insert" ON public.marketplace_leads;
CREATE POLICY "leads: anyone can insert"
  ON public.marketplace_leads FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "leads: shop members read" ON public.marketplace_leads;
CREATE POLICY "leads: shop members read"
  ON public.marketplace_leads FOR SELECT TO authenticated
  USING (is_shop_member(shop_id, auth.uid()));
DROP POLICY IF EXISTS "leads: shop members update" ON public.marketplace_leads;
CREATE POLICY "leads: shop members update"
  ON public.marketplace_leads FOR UPDATE TO authenticated
  USING (is_shop_member(shop_id, auth.uid()));
DROP TRIGGER IF EXISTS trg_marketplace_leads_updated ON public.marketplace_leads;
CREATE TRIGGER trg_marketplace_leads_updated
  BEFORE UPDATE ON public.marketplace_leads
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE IF NOT EXISTS public.referrals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  referrer_client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  referred_client_id UUID REFERENCES public.clients(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','booked','completed','rewarded','expired')),
  reward_points INT NOT NULL DEFAULT 0,
  reward_cashback_cents INT NOT NULL DEFAULT 0,
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_referrals_shop ON public.referrals (shop_id);
CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON public.referrals (referrer_client_id);
GRANT SELECT, INSERT, UPDATE ON public.referrals TO authenticated;
GRANT ALL ON public.referrals TO service_role;
ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "referrals: shop members manage" ON public.referrals;
CREATE POLICY "referrals: shop members manage"
  ON public.referrals FOR ALL TO authenticated
  USING (is_shop_member(shop_id, auth.uid()))
  WITH CHECK (is_shop_member(shop_id, auth.uid()));
DROP TRIGGER IF EXISTS trg_referrals_updated ON public.referrals;
CREATE TRIGGER trg_referrals_updated
  BEFORE UPDATE ON public.referrals
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();