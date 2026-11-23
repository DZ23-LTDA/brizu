
-- Asaas subscriptions (SaaS mensalidade da barbearia, paga via PIX)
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

CREATE POLICY "Service role manages asaas subs"
  ON public.asaas_subscriptions FOR ALL TO service_role
  USING (true) WITH CHECK (true);

CREATE INDEX idx_asaas_subs_user ON public.asaas_subscriptions(user_id);
CREATE INDEX idx_asaas_subs_shop ON public.asaas_subscriptions(shop_id);
CREATE INDEX idx_asaas_subs_customer ON public.asaas_subscriptions(asaas_customer_id);
CREATE INDEX idx_asaas_subs_subscription ON public.asaas_subscriptions(asaas_subscription_id);
CREATE INDEX idx_asaas_subs_payment ON public.asaas_subscriptions(asaas_payment_id);

CREATE TRIGGER trg_asaas_subs_updated
  BEFORE UPDATE ON public.asaas_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Reuso da has_active_plan: nova função que considera Asaas também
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
