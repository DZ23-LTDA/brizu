CREATE TABLE public.suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  contact_name TEXT,
  phone TEXT,
  email TEXT,
  document TEXT,
  notes TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX suppliers_shop_idx ON public.suppliers(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.suppliers TO authenticated;
GRANT ALL ON public.suppliers TO service_role;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "suppliers shop members" ON public.suppliers FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER suppliers_set_updated_at BEFORE UPDATE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE public.equipment (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  brand TEXT,
  serial_number TEXT,
  purchase_date DATE,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','maintenance','broken','retired')),
  notes TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX equipment_shop_idx ON public.equipment(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.equipment TO authenticated;
GRANT ALL ON public.equipment TO service_role;
ALTER TABLE public.equipment ENABLE ROW LEVEL SECURITY;
CREATE POLICY "equipment shop members" ON public.equipment FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER equipment_set_updated_at BEFORE UPDATE ON public.equipment
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE public.client_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  color TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, name)
);
CREATE INDEX client_groups_shop_idx ON public.client_groups(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.client_groups TO authenticated;
GRANT ALL ON public.client_groups TO service_role;
ALTER TABLE public.client_groups ENABLE ROW LEVEL SECURITY;
CREATE POLICY "client_groups shop members" ON public.client_groups FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER client_groups_set_updated_at BEFORE UPDATE ON public.client_groups
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE public.client_group_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.client_groups(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (group_id, client_id)
);
CREATE INDEX client_group_members_shop_idx ON public.client_group_members(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.client_group_members TO authenticated;
GRANT ALL ON public.client_group_members TO service_role;
ALTER TABLE public.client_group_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY "client_group_members shop members" ON public.client_group_members FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TABLE public.business_hours (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  opens_at TIME,
  closes_at TIME,
  break_start TIME,
  break_end TIME,
  closed BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, weekday)
);
CREATE INDEX business_hours_shop_idx ON public.business_hours(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.business_hours TO authenticated;
GRANT SELECT ON public.business_hours TO anon;
GRANT ALL ON public.business_hours TO service_role;
ALTER TABLE public.business_hours ENABLE ROW LEVEL SECURITY;
CREATE POLICY "business_hours public read" ON public.business_hours FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "business_hours shop members write" ON public.business_hours FOR INSERT TO authenticated WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "business_hours shop members update" ON public.business_hours FOR UPDATE TO authenticated USING (public.is_shop_member(shop_id, auth.uid())) WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "business_hours shop members delete" ON public.business_hours FOR DELETE TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER business_hours_set_updated_at BEFORE UPDATE ON public.business_hours
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE public.cash_movements (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES public.cash_register_sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('sangria','suprimento')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  reason TEXT,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_cash_movements_session ON public.cash_movements(session_id);
CREATE INDEX idx_cash_movements_shop ON public.cash_movements(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cash_movements TO authenticated;
GRANT ALL ON public.cash_movements TO service_role;
ALTER TABLE public.cash_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY "shop members manage cash movements"
ON public.cash_movements FOR ALL
USING (public.is_shop_member(shop_id, auth.uid()))
WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER update_cash_movements_updated_at
BEFORE UPDATE ON public.cash_movements
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
CREATE TABLE public.shop_photos (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  url TEXT,
  caption TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  storage_path TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT shop_photos_url_or_path CHECK (url IS NOT NULL OR storage_path IS NOT NULL)
);
CREATE INDEX idx_shop_photos_shop ON public.shop_photos(shop_id, sort_order);
GRANT SELECT ON public.shop_photos TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shop_photos TO authenticated;
GRANT ALL ON public.shop_photos TO service_role;
ALTER TABLE public.shop_photos ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anyone can view shop photos" ON public.shop_photos FOR SELECT USING (true);
CREATE POLICY "Members manage shop photos" ON public.shop_photos FOR ALL
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER update_shop_photos_updated_at BEFORE UPDATE ON public.shop_photos
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE public.shop_reviews (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  owner_reply TEXT,
  owner_replied_at TIMESTAMPTZ,
  customer_reply TEXT,
  customer_replied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, user_id)
);
CREATE INDEX idx_shop_reviews_shop ON public.shop_reviews(shop_id, created_at DESC);
GRANT SELECT ON public.shop_reviews TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shop_reviews TO authenticated;
GRANT ALL ON public.shop_reviews TO service_role;
ALTER TABLE public.shop_reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anyone can view reviews" ON public.shop_reviews FOR SELECT USING (true);
CREATE POLICY "Users insert own review" ON public.shop_reviews FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own review" ON public.shop_reviews FOR UPDATE TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own review" ON public.shop_reviews FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR public.is_shop_owner(shop_id, auth.uid()));
CREATE POLICY "Shop members can reply to reviews" ON public.shop_reviews FOR UPDATE TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER update_shop_reviews_updated_at BEFORE UPDATE ON public.shop_reviews
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP POLICY IF EXISTS "Gallery public read" ON storage.objects;
CREATE POLICY "Gallery public read"
  ON storage.objects FOR SELECT
  USING (
    bucket_id = 'shop-assets'
    AND (storage.foldername(name))[1] = 'gallery'
  );
DROP POLICY IF EXISTS "Gallery members upload" ON storage.objects;
CREATE POLICY "Gallery members upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'shop-assets'
    AND (storage.foldername(name))[1] = 'gallery'
    AND public.is_shop_member(((storage.foldername(name))[2])::uuid, auth.uid())
  );
DROP POLICY IF EXISTS "Gallery members delete" ON storage.objects;
CREATE POLICY "Gallery members delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'shop-assets'
    AND (storage.foldername(name))[1] = 'gallery'
    AND public.is_shop_member(((storage.foldername(name))[2])::uuid, auth.uid())
  );
CREATE TABLE IF NOT EXISTS public.review_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id UUID NOT NULL REFERENCES public.shop_reviews(id) ON DELETE CASCADE,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','email')),
  status TEXT NOT NULL CHECK (status IN ('sent','skipped','failed')),
  reason TEXT,
  recipient TEXT,
  payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS review_notifications_review_idx ON public.review_notifications(review_id);
CREATE INDEX IF NOT EXISTS review_notifications_shop_idx ON public.review_notifications(shop_id, created_at DESC);
GRANT SELECT ON public.review_notifications TO authenticated;
GRANT ALL ON public.review_notifications TO service_role;
ALTER TABLE public.review_notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Shop members read notifications" ON public.review_notifications
  FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS whatsapp_instance_name text,
  ADD COLUMN IF NOT EXISTS whatsapp_status text NOT NULL DEFAULT 'disconnected'
    CHECK (whatsapp_status IN ('disconnected','connecting','connected'));
CREATE UNIQUE INDEX IF NOT EXISTS shops_whatsapp_instance_name_key
  ON public.shops (whatsapp_instance_name)
  WHERE whatsapp_instance_name IS NOT NULL;
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS reminder_24h_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS reminder_2h_sent_at  timestamptz;
DO $$
BEGIN
  BEGIN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_messages';
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
  BEGIN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_conversations';
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;
ALTER TABLE public.whatsapp_messages
  ADD CONSTRAINT whatsapp_messages_shop_external_uniq
  UNIQUE (shop_id, external_id);
CREATE TABLE public.asaas_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  environment TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox','production')),
  asaas_customer_id TEXT,
  asaas_subscription_id TEXT,
  asaas_payment_id TEXT,
  plan TEXT NOT NULL CHECK (plan IN ('starter','pro','premium')),
  cycle TEXT NOT NULL DEFAULT 'MONTHLY' CHECK (cycle IN ('MONTHLY','YEARLY')),
  value_cents INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','overdue','canceled','expired')),
  next_due_date DATE,
  pix_qr_code TEXT,
  pix_copy_paste TEXT,
  pix_expires_at TIMESTAMPTZ,
  invoice_url TEXT,
  last_event_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.asaas_subscriptions TO authenticated;
GRANT ALL ON public.asaas_subscriptions TO service_role;
ALTER TABLE public.asaas_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owner reads own asaas subs"
  ON public.asaas_subscriptions FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.has_role(auth.uid(), 'super_admin'));
CREATE POLICY "Owner inserts own asaas subs"
  ON public.asaas_subscriptions FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());
CREATE INDEX idx_asaas_subs_user ON public.asaas_subscriptions(user_id);
CREATE INDEX idx_asaas_subs_shop ON public.asaas_subscriptions(shop_id);
CREATE INDEX idx_asaas_subs_customer ON public.asaas_subscriptions(asaas_customer_id);
CREATE INDEX idx_asaas_subs_subscription ON public.asaas_subscriptions(asaas_subscription_id);
CREATE INDEX idx_asaas_subs_payment ON public.asaas_subscriptions(asaas_payment_id);
CREATE TRIGGER trg_asaas_subs_updated
  BEFORE UPDATE ON public.asaas_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE OR REPLACE FUNCTION public.has_active_plan_any(user_uuid uuid, check_env text DEFAULT 'sandbox')
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.has_active_plan(user_uuid, check_env)
      OR EXISTS (
        SELECT 1 FROM public.asaas_subscriptions
        WHERE user_id = user_uuid
          AND environment = check_env
          AND status = 'active'
      );
$$;