ALTER TABLE public.mp_subscriptions
  ADD COLUMN IF NOT EXISTS shop_id UUID REFERENCES public.shops(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS plan TEXT,
  ADD COLUMN IF NOT EXISTS cycle TEXT,
  ADD COLUMN IF NOT EXISTS value_cents INTEGER;
CREATE INDEX IF NOT EXISTS idx_mp_subscriptions_shop ON public.mp_subscriptions(shop_id);
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ DEFAULT (now() + interval '14 days'),
  ADD COLUMN IF NOT EXISTS mp_preapproval_id TEXT,
  ADD COLUMN IF NOT EXISTS plan_cycle TEXT;
UPDATE public.shops SET trial_ends_at = created_at + interval '14 days' WHERE trial_ends_at IS NULL;
CREATE TABLE IF NOT EXISTS public.platform_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID,
  actor_email TEXT,
  action TEXT NOT NULL,
  target_user_id UUID,
  target_shop_id UUID,
  reason TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pal_actor ON public.platform_audit_log(actor_id);
CREATE INDEX IF NOT EXISTS idx_pal_target_user ON public.platform_audit_log(target_user_id);
CREATE INDEX IF NOT EXISTS idx_pal_target_shop ON public.platform_audit_log(target_shop_id);
CREATE INDEX IF NOT EXISTS idx_pal_action ON public.platform_audit_log(action);
CREATE INDEX IF NOT EXISTS idx_pal_created_at ON public.platform_audit_log(created_at DESC);
GRANT SELECT ON public.platform_audit_log TO authenticated;
GRANT ALL ON public.platform_audit_log TO service_role;
ALTER TABLE public.platform_audit_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "super_admin reads audit log" ON public.platform_audit_log;
CREATE POLICY "super_admin reads audit log"
ON public.platform_audit_log FOR SELECT TO authenticated
USING (public.has_role(auth.uid(), 'super_admin'::public.app_role));
CREATE TABLE IF NOT EXISTS public.feature_flags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID REFERENCES public.shops(id) ON DELETE CASCADE,
  flag_key TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(shop_id, flag_key)
);
CREATE INDEX IF NOT EXISTS idx_ff_shop ON public.feature_flags(shop_id);
CREATE INDEX IF NOT EXISTS idx_ff_key ON public.feature_flags(flag_key);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.feature_flags TO authenticated;
GRANT ALL ON public.feature_flags TO service_role;
ALTER TABLE public.feature_flags ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "owner reads own shop flags" ON public.feature_flags;
CREATE POLICY "owner reads own shop flags"
ON public.feature_flags FOR SELECT TO authenticated
USING (
  public.has_role(auth.uid(), 'super_admin'::public.app_role)
  OR (shop_id IS NOT NULL AND public.is_shop_owner(shop_id, auth.uid()))
);
DROP POLICY IF EXISTS "super_admin manages flags" ON public.feature_flags;
CREATE POLICY "super_admin manages flags"
ON public.feature_flags FOR ALL TO authenticated
USING (public.has_role(auth.uid(), 'super_admin'::public.app_role))
WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));
DROP TRIGGER IF EXISTS trg_ff_updated_at ON public.feature_flags;
CREATE TRIGGER trg_ff_updated_at
  BEFORE UPDATE ON public.feature_flags
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE IF NOT EXISTS public.platform_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.platform_settings TO authenticated;
GRANT ALL ON public.platform_settings TO service_role;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "super_admin manages platform settings" ON public.platform_settings;
CREATE POLICY "super_admin manages platform settings"
ON public.platform_settings FOR ALL TO authenticated
USING (public.has_role(auth.uid(), 'super_admin'::public.app_role))
WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));
DROP TRIGGER IF EXISTS trg_ps_updated_at ON public.platform_settings;
CREATE TRIGGER trg_ps_updated_at
  BEFORE UPDATE ON public.platform_settings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS marketplace_visible boolean NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS idx_shops_marketplace_visible ON public.shops(marketplace_visible) WHERE marketplace_visible = true;
CREATE TABLE IF NOT EXISTS public.platform_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','error','critical')),
  title text NOT NULL,
  message text,
  source_shop_id uuid REFERENCES public.shops(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_platform_notifications_created ON public.platform_notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_platform_notifications_unread ON public.platform_notifications(created_at DESC) WHERE read_at IS NULL;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.platform_notifications TO authenticated;
GRANT ALL ON public.platform_notifications TO service_role;
ALTER TABLE public.platform_notifications ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "super_admin manage platform notifications" ON public.platform_notifications;
CREATE POLICY "super_admin manage platform notifications" ON public.platform_notifications
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));
CREATE TABLE IF NOT EXISTS public.platform_health_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service text NOT NULL,
  status text NOT NULL CHECK (status IN ('ok','degraded','down')),
  latency_ms integer,
  message text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_platform_health_service_time ON public.platform_health_checks(service, checked_at DESC);
GRANT SELECT, INSERT ON public.platform_health_checks TO authenticated;
GRANT ALL ON public.platform_health_checks TO service_role;
ALTER TABLE public.platform_health_checks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "super_admin read health checks" ON public.platform_health_checks;
CREATE POLICY "super_admin read health checks" ON public.platform_health_checks
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role));
DROP POLICY IF EXISTS "super_admin insert health checks" ON public.platform_health_checks;
CREATE POLICY "super_admin insert health checks" ON public.platform_health_checks
  FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'::public.app_role));
CREATE OR REPLACE FUNCTION public.book_appointment_any_professional(
  _shop_id uuid,
  _service_id uuid,
  _client_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _price numeric,
  _notes text DEFAULT NULL
) RETURNS TABLE(ok boolean, appointment_id uuid, professional_id uuid, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  _prof record;
  _res record;
BEGIN
  IF _shop_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'shop_required'::text; RETURN;
  END IF;
  FOR _prof IN
    SELECT p.id
      FROM public.professionals p
     WHERE p.shop_id = _shop_id AND p.active = true
     ORDER BY (
       SELECT count(*) FROM public.appointments a
        WHERE a.professional_id = p.id
          AND a.starts_at::date = _starts_at::date
          AND a.status NOT IN ('canceled','no_show')
     ) ASC, random()
  LOOP
    SELECT * INTO _res FROM public.book_appointment_safe(
      _shop_id, _prof.id, _service_id, _client_id, _starts_at, _ends_at, _price, _notes
    );
    IF _res.ok THEN
      RETURN QUERY SELECT true, _res.appointment_id, _prof.id, NULL::text; RETURN;
    END IF;
  END LOOP;
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'no_professional_available'::text;
END; $$;
GRANT EXECUTE ON FUNCTION public.book_appointment_any_professional(uuid, uuid, uuid, timestamptz, timestamptz, numeric, text) TO authenticated, anon, service_role;
CREATE OR REPLACE FUNCTION public.link_current_auth_user_clients()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  _uid uuid := auth.uid();
  _email text;
  _phone text;
  _n integer := 0;
BEGIN
  IF _uid IS NULL THEN RETURN 0; END IF;
  SELECT u.email, COALESCE(u.raw_user_meta_data->>'phone', u.phone)
    INTO _email, _phone
    FROM auth.users u WHERE u.id = _uid;
  _n := public.link_clients_to_auth_user(_uid, _email, _phone);
  RETURN _n;
END; $$;
GRANT EXECUTE ON FUNCTION public.link_current_auth_user_clients() TO authenticated;
CREATE OR REPLACE VIEW public.marketplace_shops
WITH (security_invoker = true)
AS
SELECT
  id, slug, name, business_type,
  logo_url, cover_url, primary_color, branding,
  address, city, state, zip, latitude, longitude,
  phone, whatsapp_instance_name, whatsapp_status,
  instagram_url, facebook_url, tiktok_url, website_url, public_domain,
  business_hours,
  created_at, updated_at
FROM public.shops
WHERE marketplace_visible = true
  AND plan_status = 'active';
GRANT SELECT ON public.marketplace_shops TO anon, authenticated;
DROP POLICY IF EXISTS "Shops: anon public read" ON public.shops;
DROP POLICY IF EXISTS "Shops: authenticated public read" ON public.shops;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='shops' AND policyname='Shops: owner read'
  ) THEN
    CREATE POLICY "Shops: owner read" ON public.shops
      FOR SELECT TO authenticated
      USING (auth.uid() = owner_id);
  END IF;
END $$;