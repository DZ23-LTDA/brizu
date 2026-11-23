
CREATE TABLE public.subscription_overrides (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  old_plan TEXT,
  new_plan TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('stripe','pix','cash','manual','partner','lifetime','trial')),
  action TEXT NOT NULL CHECK (action IN ('grant','block','change_plan','trial','courtesy','lifetime','renew','cancel')),
  reason TEXT,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  granted_by UUID NOT NULL REFERENCES auth.users(id),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  active BOOLEAN NOT NULL DEFAULT true,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX subscription_overrides_shop_idx ON public.subscription_overrides(shop_id);
CREATE INDEX subscription_overrides_active_idx ON public.subscription_overrides(shop_id, active) WHERE active = true;
CREATE INDEX subscription_overrides_granted_at_idx ON public.subscription_overrides(granted_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.subscription_overrides TO authenticated;
GRANT ALL ON public.subscription_overrides TO service_role;

ALTER TABLE public.subscription_overrides ENABLE ROW LEVEL SECURITY;

CREATE POLICY "super_admin reads overrides" ON public.subscription_overrides
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'));

CREATE POLICY "super_admin inserts overrides" ON public.subscription_overrides
  FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'super_admin') AND granted_by = auth.uid());

CREATE POLICY "super_admin updates overrides" ON public.subscription_overrides
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'))
  WITH CHECK (public.has_role(auth.uid(), 'super_admin'));

CREATE POLICY "shop members read own active override" ON public.subscription_overrides
  FOR SELECT TO authenticated
  USING (active = true AND public.is_shop_member(shop_id, auth.uid()));

CREATE TRIGGER update_subscription_overrides_updated_at
  BEFORE UPDATE ON public.subscription_overrides
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Effective plan: active override has priority over Stripe / shops.plan
CREATE OR REPLACE FUNCTION public.get_effective_plan(_shop_id UUID)
RETURNS TABLE(plan TEXT, source TEXT, expires_at TIMESTAMPTZ, is_override BOOLEAN)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT * FROM (
    SELECT o.new_plan AS plan, o.source, o.expires_at, true AS is_override
    FROM public.subscription_overrides o
    WHERE o.shop_id = _shop_id
      AND o.active = true
      AND o.action <> 'cancel'
      AND (o.expires_at IS NULL OR o.expires_at > now())
    ORDER BY o.granted_at DESC
    LIMIT 1
  ) override
  UNION ALL
  SELECT s.plan, 'stripe'::text AS source, NULL::timestamptz AS expires_at, false AS is_override
  FROM public.shops s
  WHERE s.id = _shop_id
    AND NOT EXISTS (
      SELECT 1 FROM public.subscription_overrides o2
      WHERE o2.shop_id = _shop_id AND o2.active = true AND o2.action <> 'cancel'
        AND (o2.expires_at IS NULL OR o2.expires_at > now())
    )
  LIMIT 1;
$$;

-- Auto-deactivate previous active overrides for the same shop when a new one is inserted
CREATE OR REPLACE FUNCTION public.deactivate_prev_overrides()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.active = true THEN
    UPDATE public.subscription_overrides
      SET active = false, updated_at = now()
      WHERE shop_id = NEW.shop_id AND id <> NEW.id AND active = true;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_deactivate_prev_overrides
  AFTER INSERT ON public.subscription_overrides
  FOR EACH ROW EXECUTE FUNCTION public.deactivate_prev_overrides();
