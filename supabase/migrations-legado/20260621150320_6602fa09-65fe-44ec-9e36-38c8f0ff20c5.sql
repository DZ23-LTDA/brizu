ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS evolution_webhook_secret TEXT;

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_conv_created ON public.whatsapp_messages (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_appointments_shop_starts ON public.appointments (shop_id, starts_at DESC);
CREATE INDEX IF NOT EXISTS idx_finance_entries_shop_date ON public.finance_entries (shop_id, entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_commissions_shop_status ON public.commissions (shop_id, status);

ALTER TABLE public.services ADD COLUMN IF NOT EXISTS commission_pct NUMERIC(5,2);
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS commission_pct NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS min_qty INT NOT NULL DEFAULT 0;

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

CREATE OR REPLACE VIEW public.v_low_stock AS
SELECT p.id, p.shop_id, p.name, p.stock_qty, p.min_qty,
  CASE WHEN p.stock_qty <= 0 THEN 'out_of_stock'
       WHEN p.min_qty > 0 AND p.stock_qty <= p.min_qty THEN 'low'
       ELSE 'ok' END AS alert_level
FROM public.products p
WHERE p.active = true AND (p.stock_qty <= COALESCE(p.min_qty,0) OR p.stock_qty <= 0);
GRANT SELECT ON public.v_low_stock TO authenticated;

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