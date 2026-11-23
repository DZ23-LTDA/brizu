-- ============ 1) AUTOMATIONS ============
CREATE TABLE IF NOT EXISTS public.automations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('recovery','rebooking','birthday','loyalty_summary','lead_nurturing','weekly_report','campaign')),
  active boolean NOT NULL DEFAULT true,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, kind)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.automations TO authenticated;
GRANT ALL ON public.automations TO service_role;
ALTER TABLE public.automations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "automations members read" ON public.automations FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "automations owners write" ON public.automations FOR ALL TO authenticated USING (public.is_shop_owner(shop_id, auth.uid())) WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
CREATE TRIGGER trg_automations_updated BEFORE UPDATE ON public.automations FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE INDEX idx_automations_shop ON public.automations(shop_id, kind);

-- ============ 2) CAMPAIGNS ============
CREATE TABLE IF NOT EXISTS public.campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('promo','cashback','loyalty','reactivation','birthday','custom')),
  segment jsonb NOT NULL DEFAULT '{}'::jsonb,
  message text NOT NULL,
  channel text NOT NULL DEFAULT 'whatsapp' CHECK (channel IN ('whatsapp','email','sms')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','sending','sent','canceled')),
  scheduled_at timestamptz,
  sent_count int NOT NULL DEFAULT 0,
  delivered_count int NOT NULL DEFAULT 0,
  response_count int NOT NULL DEFAULT 0,
  conversion_count int NOT NULL DEFAULT 0,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.campaigns TO authenticated;
GRANT ALL ON public.campaigns TO service_role;
ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;
CREATE POLICY "campaigns members read" ON public.campaigns FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "campaigns owners write" ON public.campaigns FOR ALL TO authenticated USING (public.is_shop_owner(shop_id, auth.uid())) WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
CREATE TRIGGER trg_campaigns_updated BEFORE UPDATE ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE INDEX idx_campaigns_shop_status ON public.campaigns(shop_id, status, scheduled_at);

-- ============ 3) RECOVERY LOG ============
CREATE TABLE IF NOT EXISTS public.recovery_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  days_inactive int NOT NULL,
  bucket text NOT NULL CHECK (bucket IN ('30d','60d','90d')),
  channel text NOT NULL DEFAULT 'whatsapp',
  message text,
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','delivered','responded','converted','failed')),
  appointment_id uuid REFERENCES public.appointments(id) ON DELETE SET NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  converted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.recovery_log TO authenticated;
GRANT ALL ON public.recovery_log TO service_role;
ALTER TABLE public.recovery_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "recovery members read" ON public.recovery_log FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "recovery owners write" ON public.recovery_log FOR INSERT TO authenticated WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
CREATE POLICY "recovery owners update" ON public.recovery_log FOR UPDATE TO authenticated USING (public.is_shop_owner(shop_id, auth.uid()));
CREATE INDEX idx_recovery_shop_client ON public.recovery_log(shop_id, client_id, sent_at DESC);
CREATE INDEX idx_recovery_bucket ON public.recovery_log(shop_id, bucket, sent_at DESC);

-- ============ 4) VIEW: CHURN SCORE ============
CREATE OR REPLACE VIEW public.customer_churn_score
WITH (security_invoker = true)
AS
WITH agg AS (
  SELECT
    c.id AS client_id,
    c.shop_id,
    c.name,
    c.phone,
    COUNT(a.id) FILTER (WHERE a.status='completed') AS completed,
    COUNT(a.id) FILTER (WHERE a.status='no_show') AS no_shows,
    COUNT(a.id) FILTER (WHERE a.status='canceled') AS canceled,
    COALESCE(SUM(a.price) FILTER (WHERE a.status='completed'), 0) AS total_spent,
    MAX(a.starts_at) FILTER (WHERE a.status='completed') AS last_visit,
    EXTRACT(EPOCH FROM (now() - MAX(a.starts_at) FILTER (WHERE a.status='completed'))) / 86400 AS days_since_last
  FROM public.clients c
  LEFT JOIN public.appointments a ON a.client_id = c.id
  GROUP BY c.id, c.shop_id, c.name, c.phone
)
SELECT
  client_id, shop_id, name, phone, completed, no_shows, canceled, total_spent, last_visit,
  COALESCE(days_since_last, 999)::int AS days_since_last,
  LEAST(100, GREATEST(0,
    (COALESCE(days_since_last, 999)::int / 2)
    + (no_shows * 12)::int
    + (canceled * 4)::int
    - (LEAST(completed, 20) * 2)::int
  ))::int AS churn_score,
  CASE
    WHEN COALESCE(days_since_last, 999) >= 90 OR no_shows >= 3 THEN 'alto'
    WHEN COALESCE(days_since_last, 999) >= 45 OR no_shows >= 1 THEN 'medio'
    ELSE 'baixo'
  END AS risk_bucket
FROM agg;

GRANT SELECT ON public.customer_churn_score TO authenticated;

-- ============ 5) VIEW: BUSINESS HEALTH SCORE ============
CREATE OR REPLACE VIEW public.business_health_score
WITH (security_invoker = true)
AS
WITH base AS (
  SELECT
    s.id AS shop_id,
    s.name,
    COALESCE(SUM(a.price) FILTER (WHERE a.status='completed' AND a.starts_at >= now() - interval '30 days'), 0) AS revenue_30d,
    COUNT(a.id) FILTER (WHERE a.status='completed' AND a.starts_at >= now() - interval '30 days') AS completed_30d,
    COUNT(DISTINCT a.client_id) FILTER (WHERE a.status='completed' AND a.starts_at >= now() - interval '90 days') AS active_clients_90d
  FROM public.shops s
  LEFT JOIN public.appointments a ON a.shop_id = s.id
  GROUP BY s.id, s.name
),
extras AS (
  SELECT
    b.shop_id, b.name, b.revenue_30d, b.completed_30d, b.active_clients_90d,
    (SELECT COUNT(*) FROM public.professionals p WHERE p.shop_id = b.shop_id AND p.active = true) AS pros,
    (SELECT AVG(rating) FROM public.shop_reviews sr WHERE sr.shop_id = b.shop_id AND sr.created_at >= now() - interval '90 days') AS avg_rating
  FROM base b
)
SELECT
  shop_id, name, revenue_30d, completed_30d, pros, avg_rating, active_clients_90d,
  LEAST(100, GREATEST(0,
    ROUND(
      LEAST(100, revenue_30d::numeric / 50.0) * 0.30
      + LEAST(100, (completed_30d::numeric / NULLIF(GREATEST(pros,1) * 200, 0)) * 100) * 0.25
      + COALESCE(avg_rating, 0) * 20 * 0.20
      + LEAST(100, active_clients_90d * 2) * 0.15
      + LEAST(100, completed_30d * 1.5) * 0.10
    )::int
  ))::int AS health_score
FROM extras;

GRANT SELECT ON public.business_health_score TO authenticated;

-- ============ 6) VIEW: BIRTHDAY CLIENTS TODAY ============
CREATE OR REPLACE VIEW public.birthday_clients_today
WITH (security_invoker = true)
AS
SELECT id AS client_id, shop_id, name, phone, birthday
FROM public.clients
WHERE birthday IS NOT NULL
  AND EXTRACT(MONTH FROM birthday) = EXTRACT(MONTH FROM CURRENT_DATE)
  AND EXTRACT(DAY FROM birthday) = EXTRACT(DAY FROM CURRENT_DATE);

GRANT SELECT ON public.birthday_clients_today TO authenticated;