
-- Coluna de gateway na tabela existente
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS payment_provider TEXT NOT NULL DEFAULT 'stripe';

-- mp_subscriptions
CREATE TABLE IF NOT EXISTS public.mp_subscriptions (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  mp_preapproval_id TEXT NOT NULL UNIQUE,
  plan_id TEXT,
  payer_email TEXT,
  amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'BRL',
  frequency INT NOT NULL DEFAULT 1,
  frequency_type TEXT NOT NULL DEFAULT 'months',
  status TEXT NOT NULL DEFAULT 'pending',
  next_payment_date TIMESTAMPTZ,
  init_point TEXT,
  raw JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mp_subscriptions_user_id ON public.mp_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_mp_subscriptions_status ON public.mp_subscriptions(status);

GRANT SELECT ON public.mp_subscriptions TO authenticated;
GRANT ALL ON public.mp_subscriptions TO service_role;
ALTER TABLE public.mp_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read own mp_subscriptions"
  ON public.mp_subscriptions FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "Service role manages mp_subscriptions"
  ON public.mp_subscriptions FOR ALL
  TO service_role
  USING (true) WITH CHECK (true);

-- mp_payments
CREATE TABLE IF NOT EXISTS public.mp_payments (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  mp_payment_id TEXT NOT NULL UNIQUE,
  mp_preapproval_id TEXT,
  mp_subscription_id UUID REFERENCES public.mp_subscriptions(id) ON DELETE SET NULL,
  amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'BRL',
  payment_method TEXT,
  payment_type TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  status_detail TEXT,
  external_reference TEXT,
  description TEXT,
  payer_email TEXT,
  raw JSONB,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mp_payments_user_id ON public.mp_payments(user_id);
CREATE INDEX IF NOT EXISTS idx_mp_payments_status ON public.mp_payments(status);
CREATE INDEX IF NOT EXISTS idx_mp_payments_preapproval ON public.mp_payments(mp_preapproval_id);

GRANT SELECT ON public.mp_payments TO authenticated;
GRANT ALL ON public.mp_payments TO service_role;
ALTER TABLE public.mp_payments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read own mp_payments"
  ON public.mp_payments FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "Service role manages mp_payments"
  ON public.mp_payments FOR ALL
  TO service_role
  USING (true) WITH CHECK (true);

-- updated_at triggers (reutiliza função se existir)
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

DROP TRIGGER IF EXISTS update_mp_subscriptions_updated_at ON public.mp_subscriptions;
CREATE TRIGGER update_mp_subscriptions_updated_at
  BEFORE UPDATE ON public.mp_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_mp_payments_updated_at ON public.mp_payments;
CREATE TRIGGER update_mp_payments_updated_at
  BEFORE UPDATE ON public.mp_payments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
