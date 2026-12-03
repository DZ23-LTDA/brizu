
-- M2: marketplace toggle
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS marketplace_visible boolean NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS idx_shops_marketplace_visible ON public.shops(marketplace_visible) WHERE marketplace_visible = true;

-- M14: platform notifications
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

-- M16: health checks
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
