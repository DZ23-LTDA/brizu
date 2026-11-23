
-- COMMISSIONS
CREATE TABLE public.commissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  professional_id UUID NOT NULL REFERENCES public.professionals(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  amount NUMERIC NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','canceled')),
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX commissions_shop_idx ON public.commissions(shop_id);
CREATE INDEX commissions_pro_idx ON public.commissions(professional_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commissions TO authenticated;
GRANT ALL ON public.commissions TO service_role;
ALTER TABLE public.commissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Comm: members read"  ON public.commissions FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "Comm: owner write"   ON public.commissions FOR ALL    TO authenticated USING (public.is_shop_owner(shop_id, auth.uid())) WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));
CREATE TRIGGER trg_comm_updated BEFORE UPDATE ON public.commissions FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- SUBSCRIPTIONS (recurring plans purchased by end clients)
CREATE TABLE public.subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  plan_name TEXT NOT NULL,
  price NUMERIC NOT NULL DEFAULT 0,
  cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (cycle IN ('weekly','monthly','quarterly','yearly')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','canceled')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  next_billing_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sub_shop_idx ON public.subscriptions(shop_id);
CREATE INDEX sub_client_idx ON public.subscriptions(client_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.subscriptions TO authenticated;
GRANT ALL ON public.subscriptions TO service_role;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Sub: members read"   ON public.subscriptions FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()) OR EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid()));
CREATE POLICY "Sub: members write"  ON public.subscriptions FOR ALL    TO authenticated USING (public.is_shop_member(shop_id, auth.uid())) WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
CREATE TRIGGER trg_sub_updated BEFORE UPDATE ON public.subscriptions FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
