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
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS logo_url text,
  ADD COLUMN IF NOT EXISTS cover_url text,
  ADD COLUMN IF NOT EXISTS address text,
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS state text,
  ADD COLUMN IF NOT EXISTS zip text,
  ADD COLUMN IF NOT EXISTS instagram_url text,
  ADD COLUMN IF NOT EXISTS facebook_url text,
  ADD COLUMN IF NOT EXISTS tiktok_url text,
  ADD COLUMN IF NOT EXISTS website_url text,
  ADD COLUMN IF NOT EXISTS business_hours jsonb DEFAULT '{
    "mon":{"open":"09:00","close":"19:00","closed":false},
    "tue":{"open":"09:00","close":"19:00","closed":false},
    "wed":{"open":"09:00","close":"19:00","closed":false},
    "thu":{"open":"09:00","close":"19:00","closed":false},
    "fri":{"open":"09:00","close":"19:00","closed":false},
    "sat":{"open":"09:00","close":"18:00","closed":false},
    "sun":{"open":"09:00","close":"13:00","closed":true}
  }'::jsonb,
  ADD COLUMN IF NOT EXISTS branding jsonb DEFAULT '{"primary_color":"#0ea5e9","accent_color":"#f59e0b","font":"Inter"}'::jsonb,
  ADD COLUMN IF NOT EXISTS public_domain text,
  ADD COLUMN IF NOT EXISTS onboarding_completed_at timestamptz;
DROP POLICY IF EXISTS "shop-assets read" ON storage.objects;
CREATE POLICY "shop-assets read"
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'shop-assets'
  AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
);
DROP POLICY IF EXISTS "shop-assets insert" ON storage.objects;
CREATE POLICY "shop-assets insert"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'shop-assets'
  AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
);
DROP POLICY IF EXISTS "shop-assets update" ON storage.objects;
CREATE POLICY "shop-assets update"
ON storage.objects FOR UPDATE TO authenticated
USING (
  bucket_id = 'shop-assets'
  AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
);
DROP POLICY IF EXISTS "shop-assets delete" ON storage.objects;
CREATE POLICY "shop-assets delete"
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'shop-assets'
  AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
);
CREATE TABLE IF NOT EXISTS public.sofia_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'Nova conversa',
  persona text NOT NULL DEFAULT 'default',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sofia_threads_user_idx ON public.sofia_threads(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS sofia_threads_shop_idx ON public.sofia_threads(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sofia_threads TO authenticated;
GRANT ALL ON public.sofia_threads TO service_role;
ALTER TABLE public.sofia_threads ENABLE ROW LEVEL SECURITY;
CREATE POLICY "sofia_threads_own_select" ON public.sofia_threads
  FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "sofia_threads_own_insert" ON public.sofia_threads
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
CREATE POLICY "sofia_threads_own_update" ON public.sofia_threads
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY "sofia_threads_own_delete" ON public.sofia_threads
  FOR DELETE TO authenticated USING (user_id = auth.uid());
CREATE TABLE IF NOT EXISTS public.sofia_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES public.sofia_threads(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant','system','tool')),
  parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sofia_messages_thread_idx ON public.sofia_messages(thread_id, created_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sofia_messages TO authenticated;
GRANT ALL ON public.sofia_messages TO service_role;
ALTER TABLE public.sofia_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "sofia_messages_own_select" ON public.sofia_messages
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.sofia_threads t WHERE t.id = thread_id AND t.user_id = auth.uid())
  );
CREATE POLICY "sofia_messages_own_insert" ON public.sofia_messages
  FOR INSERT TO authenticated WITH CHECK (
    EXISTS (SELECT 1 FROM public.sofia_threads t WHERE t.id = thread_id AND t.user_id = auth.uid())
  );
CREATE POLICY "sofia_messages_own_delete" ON public.sofia_messages
  FOR DELETE TO authenticated USING (
    EXISTS (SELECT 1 FROM public.sofia_threads t WHERE t.id = thread_id AND t.user_id = auth.uid())
  );
CREATE TABLE IF NOT EXISTS public.sofia_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  thread_id uuid REFERENCES public.sofia_threads(id) ON DELETE SET NULL,
  persona text NOT NULL DEFAULT 'default',
  action text NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  result jsonb,
  status text NOT NULL DEFAULT 'success' CHECK (status IN ('success','error','pending','approved','denied')),
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sofia_audit_user_idx ON public.sofia_audit_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sofia_audit_shop_idx ON public.sofia_audit_log(shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sofia_audit_action_idx ON public.sofia_audit_log(action);
GRANT SELECT, INSERT ON public.sofia_audit_log TO authenticated;
GRANT ALL ON public.sofia_audit_log TO service_role;
ALTER TABLE public.sofia_audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "sofia_audit_own_select" ON public.sofia_audit_log
  FOR SELECT TO authenticated USING (
    user_id = auth.uid() OR public.has_role(auth.uid(), 'super_admin')
  );
CREATE POLICY "sofia_audit_own_insert" ON public.sofia_audit_log
  FOR INSERT TO authenticated WITH CHECK (
    user_id = auth.uid() OR user_id IS NULL
  );
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS automations jsonb NOT NULL DEFAULT jsonb_build_object('confirmation', true, 'reminder_24h', true, 'reminder_2h', false, 'nps', false, 'reactivation', false, 'waiting_list', true);
COMMENT ON COLUMN public.shops.automations IS 'Toggles for Sofia/WhatsApp automations';
CREATE TABLE public.comandas (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  appointment_id uuid REFERENCES public.appointments(id) ON DELETE SET NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  professional_id uuid REFERENCES public.professionals(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','canceled')),
  payment_method text CHECK (payment_method IN ('cash','pix','credit','debit','other')),
  total_cents int NOT NULL DEFAULT 0,
  discount_cents int NOT NULL DEFAULT 0,
  notes text,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  opened_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_comandas_shop_status ON public.comandas(shop_id, status);
CREATE INDEX idx_comandas_appointment ON public.comandas(appointment_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.comandas TO authenticated;
GRANT ALL ON public.comandas TO service_role;
ALTER TABLE public.comandas ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Shop members manage comandas" ON public.comandas FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER set_comandas_updated_at BEFORE UPDATE ON public.comandas
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE public.comanda_items (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  comanda_id uuid NOT NULL REFERENCES public.comandas(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('service','product','other')),
  service_id uuid REFERENCES public.services(id) ON DELETE SET NULL,
  name text NOT NULL,
  unit_price_cents int NOT NULL DEFAULT 0,
  quantity int NOT NULL DEFAULT 1 CHECK (quantity > 0),
  total_cents int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_comanda_items_comanda ON public.comanda_items(comanda_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.comanda_items TO authenticated;
GRANT ALL ON public.comanda_items TO service_role;
ALTER TABLE public.comanda_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Shop members manage comanda items" ON public.comanda_items FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE OR REPLACE FUNCTION public.recalc_comanda_total()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _cid uuid; _sum int;
BEGIN
  _cid := COALESCE(NEW.comanda_id, OLD.comanda_id);
  SELECT COALESCE(SUM(total_cents), 0) INTO _sum
    FROM public.comanda_items WHERE comanda_id = _cid;
  UPDATE public.comandas SET total_cents = _sum, updated_at = now() WHERE id = _cid;
  RETURN NEW;
END $$;
CREATE TRIGGER comanda_items_recalc
  AFTER INSERT OR UPDATE OR DELETE ON public.comanda_items
  FOR EACH ROW EXECUTE FUNCTION public.recalc_comanda_total();
CREATE OR REPLACE FUNCTION public.on_comanda_closed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _cat_id uuid; _net int;
BEGIN
  IF NEW.status = 'closed' AND (OLD.status IS DISTINCT FROM 'closed') THEN
    _net := GREATEST(0, NEW.total_cents - COALESCE(NEW.discount_cents, 0));
    IF _net > 0 THEN
      SELECT id INTO _cat_id FROM public.finance_categories
        WHERE shop_id = NEW.shop_id AND kind = 'income' AND lower(name) = 'comandas' LIMIT 1;
      IF _cat_id IS NULL THEN
        INSERT INTO public.finance_categories (shop_id, name, kind, color)
          VALUES (NEW.shop_id, 'Comandas', 'income', '#0ea5e9')
          RETURNING id INTO _cat_id;
      END IF;
      INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date)
        VALUES (NEW.shop_id, _cat_id, 'income', _net,
                'Comanda ' || substr(NEW.id::text,1,8) || COALESCE(' • '||NEW.payment_method, ''),
                COALESCE(NEW.closed_at, now())::date);
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER comandas_on_close
  AFTER UPDATE ON public.comandas
  FOR EACH ROW EXECUTE FUNCTION public.on_comanda_closed();