CREATE TABLE public.support_departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name text NOT NULL,
  color text NOT NULL DEFAULT '#3b82f6',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, name)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.support_departments TO authenticated;
GRANT ALL ON public.support_departments TO service_role;
ALTER TABLE public.support_departments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "dept_members_all" ON public.support_departments
  FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER trg_dept_updated BEFORE UPDATE ON public.support_departments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE INDEX idx_dept_shop ON public.support_departments(shop_id);
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS ai_score int,
  ADD COLUMN IF NOT EXISTS ai_temperature text CHECK (ai_temperature IN ('cold','warm','hot')),
  ADD COLUMN IF NOT EXISTS ai_tier text CHECK (ai_tier IN ('bronze','silver','gold','black')),
  ADD COLUMN IF NOT EXISTS ai_memory_summary text,
  ADD COLUMN IF NOT EXISTS ai_last_analyzed_at timestamptz,
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('baixo','normal','medio','alto','critico')),
  ADD COLUMN IF NOT EXISTS department_id uuid REFERENCES public.support_departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assigned_professional_id uuid REFERENCES public.professionals(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ai_paused_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by uuid;
CREATE INDEX IF NOT EXISTS idx_wa_conv_priority ON public.whatsapp_conversations(shop_id, priority);
CREATE INDEX IF NOT EXISTS idx_wa_conv_dept ON public.whatsapp_conversations(department_id);
CREATE INDEX IF NOT EXISTS idx_wa_conv_assigned_pro ON public.whatsapp_conversations(assigned_professional_id);
CREATE INDEX IF NOT EXISTS idx_wa_conv_ai_temp ON public.whatsapp_conversations(shop_id, ai_temperature, ai_score DESC);
INSERT INTO public.support_departments (shop_id, name, color)
SELECT s.id, d.name, d.color
FROM public.shops s
CROSS JOIN (VALUES
  ('Atendimento', '#3b82f6'),
  ('Financeiro', '#10b981'),
  ('Cobrança', '#f59e0b')
) AS d(name, color)
ON CONFLICT (shop_id, name) DO NOTHING;
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS ai_auto_reply_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ai_paused_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ai_system_prompt TEXT,
  ADD COLUMN IF NOT EXISTS evolution_webhook_secret TEXT;
CREATE INDEX IF NOT EXISTS idx_shops_ai_auto_reply
  ON public.shops(id) WHERE ai_auto_reply_enabled = true;
CREATE POLICY "shop members upload whatsapp-media"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'whatsapp-media'
    AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
  );
CREATE POLICY "shop members read whatsapp-media"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'whatsapp-media'
    AND public.is_shop_member((storage.foldername(name))[1]::uuid, auth.uid())
  );
ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS public.whatsapp_message_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.whatsapp_conversations(id) ON DELETE CASCADE,
  message_id UUID REFERENCES public.whatsapp_messages(id) ON DELETE SET NULL,
  external_id TEXT,
  kind TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  source TEXT NOT NULL DEFAULT 'server_fn',
  payload JSONB,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT ON public.whatsapp_message_logs TO authenticated;
GRANT ALL ON public.whatsapp_message_logs TO service_role;
ALTER TABLE public.whatsapp_message_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "shop members read wa logs"
  ON public.whatsapp_message_logs FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));
CREATE INDEX IF NOT EXISTS whatsapp_message_logs_conv_idx
  ON public.whatsapp_message_logs (conversation_id, created_at DESC);
DO $$
BEGIN
  BEGIN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.whatsapp_message_logs';
  EXCEPTION WHEN duplicate_object THEN NULL;
  END;
END $$;
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_conv_created ON public.whatsapp_messages (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_appointments_shop_starts ON public.appointments (shop_id, starts_at DESC);
CREATE INDEX IF NOT EXISTS idx_finance_entries_shop_date2 ON public.finance_entries (shop_id, entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_commissions_shop_status ON public.commissions (shop_id, status);
ALTER TABLE public.services ADD COLUMN IF NOT EXISTS commission_pct NUMERIC(5,2);
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS commission_pct NUMERIC(5,2);
CREATE OR REPLACE FUNCTION public.on_appointment_completed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _points int; _cat_id uuid; _prof_pct numeric; _svc_pct numeric; _pct numeric; _commission numeric;
BEGIN
  IF NEW.status = 'completed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'completed') THEN
    IF NEW.client_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      _points := GREATEST(1, floor(NEW.price)::int);
      INSERT INTO public.loyalty_transactions (shop_id, client_id, kind, points_delta, cashback_delta_cents, reason, appointment_id)
      VALUES (NEW.shop_id, NEW.client_id, 'earn_points', _points, 0, 'Atendimento concluído', NEW.id);
    END IF;
    IF NEW.price IS NOT NULL AND NEW.price > 0 THEN
      SELECT id INTO _cat_id FROM public.finance_categories WHERE shop_id = NEW.shop_id AND kind = 'income' AND lower(name) = 'serviços' LIMIT 1;
      IF _cat_id IS NULL THEN
        INSERT INTO public.finance_categories (shop_id, name, kind, color) VALUES (NEW.shop_id, 'Serviços', 'income', '#10b981')
          ON CONFLICT (shop_id, name, kind) DO UPDATE SET active = true RETURNING id INTO _cat_id;
      END IF;
      INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date, appointment_id)
      VALUES (NEW.shop_id, _cat_id, 'income', (NEW.price * 100)::int, 'Atendimento concluído', NEW.starts_at::date, NEW.id);
    END IF;
    IF NEW.professional_id IS NOT NULL AND NEW.price IS NOT NULL AND NEW.price > 0 THEN
      SELECT commission_pct INTO _prof_pct FROM public.professionals WHERE id = NEW.professional_id;
      IF NEW.service_id IS NOT NULL THEN
        SELECT commission_pct INTO _svc_pct FROM public.services WHERE id = NEW.service_id;
      END IF;
      _pct := COALESCE(_svc_pct, _prof_pct);
      IF _pct IS NOT NULL AND _pct > 0 THEN
        _commission := round((NEW.price * _pct / 100.0)::numeric, 2);
        INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
        VALUES (NEW.shop_id, NEW.professional_id, NEW.id, _commission, 'pending') ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END; $$;
CREATE TABLE IF NOT EXISTS public.client_photos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('before','after','reference')),
  storage_path TEXT NOT NULL,
  caption TEXT,
  taken_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.client_photos TO authenticated;
GRANT ALL ON public.client_photos TO service_role;
ALTER TABLE public.client_photos ENABLE ROW LEVEL SECURITY;
CREATE POLICY "client_photos_member_all" ON public.client_photos FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid())) WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE INDEX IF NOT EXISTS idx_client_photos_client ON public.client_photos (client_id, taken_at DESC);
CREATE TABLE IF NOT EXISTS public.whatsapp_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  message TEXT NOT NULL,
  segment_filter JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','queued','sending','completed','canceled','failed')),
  scheduled_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  total_recipients INT NOT NULL DEFAULT 0,
  sent_count INT NOT NULL DEFAULT 0,
  failed_count INT NOT NULL DEFAULT 0,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.whatsapp_campaign_recipients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES public.whatsapp_campaigns(id) ON DELETE CASCADE,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id UUID REFERENCES public.clients(id) ON DELETE SET NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','delivered','read','failed','skipped')),
  sent_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_campaigns TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_campaign_recipients TO authenticated;
GRANT ALL ON public.whatsapp_campaigns, public.whatsapp_campaign_recipients TO service_role;
ALTER TABLE public.whatsapp_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_campaign_recipients ENABLE ROW LEVEL SECURITY;
CREATE POLICY "wa_campaigns_member_all" ON public.whatsapp_campaigns FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid())) WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "wa_campaign_recipients_member_all" ON public.whatsapp_campaign_recipients FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid())) WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE INDEX IF NOT EXISTS idx_wa_camp_recipients_campaign_status ON public.whatsapp_campaign_recipients (campaign_id, status);
CREATE TRIGGER trg_wa_campaigns_updated BEFORE UPDATE ON public.whatsapp_campaigns
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE VIEW public.v_low_stock WITH (security_invoker = true) AS
SELECT p.id, p.shop_id, p.name, p.stock_qty, p.min_stock,
  CASE WHEN p.stock_qty <= 0 THEN 'out_of_stock'
       WHEN p.min_stock > 0 AND p.stock_qty <= p.min_stock THEN 'low'
       ELSE 'ok' END AS alert_level
FROM public.products p
WHERE p.active = true AND (p.stock_qty <= COALESCE(p.min_stock,0) OR p.stock_qty <= 0);
GRANT SELECT ON public.v_low_stock TO authenticated;
CREATE POLICY "client_photos_member_select" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'client-photos' AND EXISTS (
    SELECT 1 FROM public.shops s WHERE s.id::text = split_part(name, '/', 1)
      AND public.is_shop_member(s.id, auth.uid())
  ));
CREATE POLICY "client_photos_member_write" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'client-photos' AND EXISTS (
    SELECT 1 FROM public.shops s WHERE s.id::text = split_part(name, '/', 1)
      AND public.is_shop_member(s.id, auth.uid())
  ));
CREATE POLICY "client_photos_member_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'client-photos' AND EXISTS (
    SELECT 1 FROM public.shops s WHERE s.id::text = split_part(name, '/', 1)
      AND public.is_shop_member(s.id, auth.uid())
  ));
CREATE TABLE IF NOT EXISTS public.conversation_tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name text NOT NULL,
  color text NOT NULL DEFAULT '#64748b',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, name)
);
CREATE INDEX IF NOT EXISTS idx_conversation_tags_shop ON public.conversation_tags(shop_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.conversation_tags TO authenticated;
GRANT ALL ON public.conversation_tags TO service_role;
ALTER TABLE public.conversation_tags ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tags_member_all" ON public.conversation_tags FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER trg_conversation_tags_updated_at BEFORE UPDATE ON public.conversation_tags
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE IF NOT EXISTS public.sofia_global_config (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  system_prompt text,
  persona text,
  tone text,
  behavior text,
  rules text,
  company_context text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sofia_global_config TO authenticated;
GRANT ALL ON public.sofia_global_config TO service_role;
ALTER TABLE public.sofia_global_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY "sofia_cfg_member_all" ON public.sofia_global_config FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER trg_sofia_cfg_updated_at BEFORE UPDATE ON public.sofia_global_config
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TABLE IF NOT EXISTS public.integration_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  provider text NOT NULL,
  kind text,
  event text NOT NULL,
  status text NOT NULL CHECK (status IN ('ok','error','info','warn')),
  error text,
  payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_integration_logs_shop_created ON public.integration_logs(shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_integration_logs_provider ON public.integration_logs(shop_id, provider, created_at DESC);
GRANT SELECT ON public.integration_logs TO authenticated;
GRANT ALL ON public.integration_logs TO service_role;
ALTER TABLE public.integration_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "intlogs_member_select" ON public.integration_logs FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "intlogs_member_insert" ON public.integration_logs FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));