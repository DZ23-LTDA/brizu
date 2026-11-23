
-- ============ M12 — PERFORMANCE ============
CREATE INDEX IF NOT EXISTS idx_marketplace_analytics_shop_created
  ON public.marketplace_analytics (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_marketplace_analytics_event_created
  ON public.marketplace_analytics (event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_appointments_shop_starts
  ON public.appointments (shop_id, starts_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_reviews_shop_created
  ON public.shop_reviews (shop_id, created_at DESC);

-- ============ M02 — MARKETPLACE PREMIUM FLAG ============
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS marketplace_premium BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS marketplace_premium_until TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_shops_premium ON public.shops (marketplace_premium) WHERE marketplace_premium = true;

-- ============ M01 — MARKETPLACE SCORE / RANKING ============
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

-- ============ M03 — LEAD ENGINE ============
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

CREATE POLICY "leads: anyone can insert"
  ON public.marketplace_leads FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "leads: shop members read"
  ON public.marketplace_leads FOR SELECT TO authenticated
  USING (is_shop_member(shop_id, auth.uid()));
CREATE POLICY "leads: shop members update"
  ON public.marketplace_leads FOR UPDATE TO authenticated
  USING (is_shop_member(shop_id, auth.uid()));

CREATE TRIGGER trg_marketplace_leads_updated
  BEFORE UPDATE ON public.marketplace_leads
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ============ M06 — REFERRALS ============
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
GRANT SELECT ON public.referrals TO anon;
GRANT ALL ON public.referrals TO service_role;

ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;

CREATE POLICY "referrals: public lookup by code"
  ON public.referrals FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "referrals: shop members manage"
  ON public.referrals FOR ALL TO authenticated
  USING (is_shop_member(shop_id, auth.uid()))
  WITH CHECK (is_shop_member(shop_id, auth.uid()));

CREATE TRIGGER trg_referrals_updated
  BEFORE UPDATE ON public.referrals
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
