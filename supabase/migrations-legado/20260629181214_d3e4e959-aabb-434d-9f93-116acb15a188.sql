
-- 1) Drop MP/Asaas tables (confirmed empty by user)
DROP TABLE IF EXISTS public.mp_payments CASCADE;
DROP TABLE IF EXISTS public.mp_subscriptions CASCADE;
DROP TABLE IF EXISTS public.asaas_subscriptions CASCADE;

-- 2) Unschedule cron jobs related to MP / Asaas (best-effort; ignore if absent)
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT jobid, jobname FROM cron.job
    WHERE jobname ILIKE '%mp%' OR jobname ILIKE '%mercado%' OR jobname ILIKE '%asaas%'
       OR command ILIKE '%mp-pix-renewals%' OR command ILIKE '%mp-reconcile%'
       OR command ILIKE '%mercadopago%' OR command ILIKE '%asaas%'
  LOOP
    PERFORM cron.unschedule(r.jobid);
  END LOOP;
END $$;

-- 3) Create misticpay_transactions table for Pix charges
CREATE TABLE public.misticpay_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id TEXT NOT NULL UNIQUE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  shop_id UUID REFERENCES public.shops(id) ON DELETE SET NULL,
  plan TEXT,
  cycle TEXT,
  amount NUMERIC(12,2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDENTE',
  qr_code_base64 TEXT,
  qr_code_url TEXT,
  copy_paste TEXT,
  payer_name TEXT,
  payer_document TEXT,
  description TEXT,
  e2e TEXT,
  fee NUMERIC(12,2),
  raw JSONB,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT ON public.misticpay_transactions TO authenticated;
GRANT ALL ON public.misticpay_transactions TO service_role;

ALTER TABLE public.misticpay_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can view their own misticpay transactions"
  ON public.misticpay_transactions FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE INDEX idx_misticpay_transactions_user_id ON public.misticpay_transactions(user_id);
CREATE INDEX idx_misticpay_transactions_shop_id ON public.misticpay_transactions(shop_id);
CREATE INDEX idx_misticpay_transactions_status ON public.misticpay_transactions(status);

CREATE TRIGGER update_misticpay_transactions_updated_at
  BEFORE UPDATE ON public.misticpay_transactions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
