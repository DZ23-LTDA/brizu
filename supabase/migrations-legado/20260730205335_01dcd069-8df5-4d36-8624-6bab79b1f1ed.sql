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
DROP POLICY IF EXISTS "automations members read" ON public.automations;
CREATE POLICY "automations members read" ON public.automations FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
DROP POLICY IF EXISTS "automations owners write" ON public.automations;
CREATE POLICY "automations owners write" ON public.automations FOR ALL TO authenticated USING (public.is_shop_owner(shop_id, auth.uid())) WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
DROP TRIGGER IF EXISTS trg_automations_updated ON public.automations;
CREATE TRIGGER trg_automations_updated BEFORE UPDATE ON public.automations FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE INDEX IF NOT EXISTS idx_automations_shop ON public.automations(shop_id, kind);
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
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.campaigns TO authenticated;
GRANT ALL ON public.campaigns TO service_role;
ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "campaigns members read" ON public.campaigns;
CREATE POLICY "campaigns members read" ON public.campaigns FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
DROP POLICY IF EXISTS "campaigns owners write" ON public.campaigns;
CREATE POLICY "campaigns owners write" ON public.campaigns FOR ALL TO authenticated USING (public.is_shop_owner(shop_id, auth.uid())) WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
DROP TRIGGER IF EXISTS trg_campaigns_updated ON public.campaigns;
CREATE TRIGGER trg_campaigns_updated BEFORE UPDATE ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE INDEX IF NOT EXISTS idx_campaigns_shop_status ON public.campaigns(shop_id, status, scheduled_at);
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
DROP POLICY IF EXISTS "recovery members read" ON public.recovery_log;
CREATE POLICY "recovery members read" ON public.recovery_log FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
DROP POLICY IF EXISTS "recovery owners write" ON public.recovery_log;
CREATE POLICY "recovery owners write" ON public.recovery_log FOR INSERT TO authenticated WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
DROP POLICY IF EXISTS "recovery owners update" ON public.recovery_log;
CREATE POLICY "recovery owners update" ON public.recovery_log FOR UPDATE TO authenticated USING (public.is_shop_owner(shop_id, auth.uid()));
CREATE INDEX IF NOT EXISTS idx_recovery_shop_client ON public.recovery_log(shop_id, client_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_recovery_bucket ON public.recovery_log(shop_id, bucket, sent_at DESC);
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
CREATE OR REPLACE VIEW public.birthday_clients_today
WITH (security_invoker = true)
AS
SELECT id AS client_id, shop_id, name, phone, birthday
FROM public.clients
WHERE birthday IS NOT NULL
  AND EXTRACT(MONTH FROM birthday) = EXTRACT(MONTH FROM CURRENT_DATE)
  AND EXTRACT(DAY FROM birthday) = EXTRACT(DAY FROM CURRENT_DATE);
GRANT SELECT ON public.birthday_clients_today TO authenticated;
DROP POLICY IF EXISTS "referrals: public lookup by code" ON public.referrals;
CREATE OR REPLACE FUNCTION public.lookup_referral_code(p_code text)
RETURNS TABLE(code text, status text, reward_points integer, reward_cashback_cents integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.code, r.status, r.reward_points, r.reward_cashback_cents
  FROM public.referrals r
  WHERE r.code = p_code
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.lookup_referral_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lookup_referral_code(text) TO anon, authenticated;
DROP POLICY IF EXISTS "shop members manage cash movements" ON public.cash_movements;
CREATE POLICY "shop members manage cash movements"
  ON public.cash_movements
  FOR ALL
  TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
DROP POLICY IF EXISTS "leads: anyone can insert" ON public.marketplace_leads;
CREATE POLICY "leads: anyone can insert" ON public.marketplace_leads
  FOR INSERT TO anon, authenticated
  WITH CHECK (
    shop_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.shops s WHERE s.id = marketplace_leads.shop_id)
  );
DROP POLICY IF EXISTS "MA: anyone can insert" ON public.marketplace_analytics;
CREATE POLICY "MA: anyone can insert" ON public.marketplace_analytics
  FOR INSERT TO anon, authenticated
  WITH CHECK (
    shop_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.shops s WHERE s.id = marketplace_analytics.shop_id)
  );
DROP POLICY IF EXISTS pct_select_scoped ON public.professional_calendar_tokens;
DROP POLICY IF EXISTS pct_modify_scoped ON public.professional_calendar_tokens;
DROP POLICY IF EXISTS pct_select_owner_only ON public.professional_calendar_tokens;
CREATE POLICY pct_select_owner_only ON public.professional_calendar_tokens
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.professionals p
      WHERE p.id = professional_calendar_tokens.professional_id
        AND (
          p.user_id = auth.uid()
          OR public.is_shop_owner(p.shop_id, auth.uid())
          OR public.has_role(auth.uid(), 'super_admin'::app_role)
        )
    )
  );
DROP POLICY IF EXISTS pct_modify_owner_only ON public.professional_calendar_tokens;
CREATE POLICY pct_modify_owner_only ON public.professional_calendar_tokens
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.professionals p
      WHERE p.id = professional_calendar_tokens.professional_id
        AND (
          p.user_id = auth.uid()
          OR public.is_shop_owner(p.shop_id, auth.uid())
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
          OR public.is_shop_owner(p.shop_id, auth.uid())
          OR public.has_role(auth.uid(), 'super_admin'::app_role)
        )
    )
  );
DROP POLICY IF EXISTS "members read providers" ON public.integration_providers;
DROP POLICY IF EXISTS "owners manage providers" ON public.integration_providers;
DROP POLICY IF EXISTS ip_owner_only ON public.integration_providers;
CREATE POLICY ip_owner_only ON public.integration_providers
  FOR ALL TO authenticated
  USING (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::app_role)
  )
  WITH CHECK (
    public.is_shop_owner(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::app_role)
  );
REVOKE SELECT (commission_pct) ON public.professionals FROM anon;
REVOKE SELECT (commission_pct) ON public.services FROM anon;
REVOKE SELECT (user_id) ON public.professionals FROM anon;
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _phone TEXT;
  _flow  TEXT;
  _shop_name TEXT;
  _shop_slug TEXT;
  _shop_phone TEXT;
  _shop_id UUID;
BEGIN
  _phone      := NEW.raw_user_meta_data ->> 'phone';
  _flow       := lower(coalesce(NEW.raw_user_meta_data ->> 'flow', 'customer'));
  _shop_name  := NEW.raw_user_meta_data ->> 'shop_name';
  _shop_slug  := NEW.raw_user_meta_data ->> 'shop_slug';
  _shop_phone := coalesce(NEW.raw_user_meta_data ->> 'shop_phone', _phone);
  INSERT INTO public.profiles (id, full_name, phone, avatar_url)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name', ''),
    _phone,
    NEW.raw_user_meta_data ->> 'avatar_url'
  ) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'user') ON CONFLICT DO NOTHING;
  IF _flow = 'owner' AND _shop_name IS NOT NULL AND length(trim(_shop_name)) > 0 THEN
    IF _shop_slug IS NULL OR length(trim(_shop_slug)) = 0 THEN
      _shop_slug := regexp_replace(lower(_shop_name), '[^a-z0-9]+', '-', 'g');
      _shop_slug := trim(both '-' from _shop_slug);
    END IF;
    WHILE EXISTS (SELECT 1 FROM public.shops WHERE slug = _shop_slug) LOOP
      _shop_slug := _shop_slug || '-' || substr(md5(random()::text), 1, 4);
    END LOOP;
    INSERT INTO public.shops (owner_id, name, slug, phone)
    VALUES (NEW.id, _shop_name, _shop_slug, _shop_phone)
    RETURNING id INTO _shop_id;
    INSERT INTO public.shop_members (shop_id, user_id, role)
    VALUES (_shop_id, NEW.id, 'owner')
    ON CONFLICT DO NOTHING;
    INSERT INTO public.no_show_rules (shop_id) VALUES (_shop_id)
    ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'owner'::public.app_role)
    ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'customer'::public.app_role)
    ON CONFLICT DO NOTHING;
  END IF;
  IF lower(NEW.email) = 'zodyprado@gmail.com' THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'super_admin') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'owner') ON CONFLICT DO NOTHING;
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'admin') ON CONFLICT DO NOTHING;
  END IF;
  PERFORM public.link_clients_to_auth_user(NEW.id, NEW.email, _phone);
  RETURN NEW;
END;
$function$;
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS import_id uuid;
CREATE INDEX IF NOT EXISTS idx_shops_import_id ON public.shops(import_id);
CREATE INDEX IF NOT EXISTS idx_shops_source ON public.shops(source);
CREATE TABLE IF NOT EXISTS public.marketplace_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid,
  filename text NOT NULL,
  total_rows int NOT NULL DEFAULT 0,
  success_rows int NOT NULL DEFAULT 0,
  error_rows int NOT NULL DEFAULT 0,
  duplicate_rows int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending',
  mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.marketplace_imports TO authenticated;
GRANT ALL ON public.marketplace_imports TO service_role;
ALTER TABLE public.marketplace_imports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "super_admin manage marketplace_imports" ON public.marketplace_imports;
CREATE POLICY "super_admin manage marketplace_imports"
  ON public.marketplace_imports
  FOR ALL
  TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'));
DROP TRIGGER IF EXISTS update_marketplace_imports_updated_at ON public.marketplace_imports;
CREATE TRIGGER update_marketplace_imports_updated_at
  BEFORE UPDATE ON public.marketplace_imports
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP VIEW IF EXISTS public.marketplace_shops;
CREATE VIEW public.marketplace_shops
WITH (security_invoker = false, security_barrier = true) AS
SELECT
  id, slug, name, business_type, logo_url, cover_url, primary_color,
  branding, address, city, state, zip, latitude, longitude, phone,
  whatsapp_instance_name, whatsapp_status, instagram_url, facebook_url,
  tiktok_url, website_url, public_domain, business_hours,
  marketplace_premium,
  created_at, updated_at
FROM public.shops
WHERE marketplace_visible = true
  AND plan_status = 'active';
GRANT SELECT ON public.marketplace_shops TO anon, authenticated;
GRANT ALL    ON public.marketplace_shops TO service_role;
CREATE TABLE IF NOT EXISTS public.user_passkeys (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  counter BIGINT NOT NULL DEFAULT 0,
  transports TEXT[],
  device_name TEXT,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_passkeys_user_id ON public.user_passkeys(user_id);
CREATE INDEX IF NOT EXISTS idx_user_passkeys_cred ON public.user_passkeys(credential_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_passkeys TO authenticated;
GRANT ALL ON public.user_passkeys TO service_role;
ALTER TABLE public.user_passkeys ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "passkeys: owner read" ON public.user_passkeys;
CREATE POLICY "passkeys: owner read"   ON public.user_passkeys FOR SELECT TO authenticated USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "passkeys: owner insert" ON public.user_passkeys;
CREATE POLICY "passkeys: owner insert" ON public.user_passkeys FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "passkeys: owner update" ON public.user_passkeys;
CREATE POLICY "passkeys: owner update" ON public.user_passkeys FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "passkeys: owner delete" ON public.user_passkeys;
CREATE POLICY "passkeys: owner delete" ON public.user_passkeys FOR DELETE TO authenticated USING (auth.uid() = user_id);
CREATE TABLE IF NOT EXISTS public.passkey_challenges (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  challenge TEXT NOT NULL,
  user_id UUID,
  email TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('register','authenticate')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '5 minutes'
);
CREATE INDEX IF NOT EXISTS idx_passkey_challenges_challenge ON public.passkey_challenges(challenge);
GRANT ALL ON public.passkey_challenges TO service_role;
ALTER TABLE public.passkey_challenges ENABLE ROW LEVEL SECURITY;