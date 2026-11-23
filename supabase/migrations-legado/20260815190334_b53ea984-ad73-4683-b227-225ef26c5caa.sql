-- Add event_id for idempotency in MisticPay transactions
ALTER TABLE public.misticpay_transactions ADD COLUMN IF NOT EXISTS event_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_misticpay_event_id ON public.misticpay_transactions(event_id) WHERE event_id IS NOT NULL;

-- Ensure stripe_subscriptions has shop_id and event_id
ALTER TABLE public.stripe_subscriptions ADD COLUMN IF NOT EXISTS shop_id UUID REFERENCES public.shops(id) ON DELETE CASCADE;
ALTER TABLE public.stripe_subscriptions ADD COLUMN IF NOT EXISTS event_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_stripe_event_id ON public.stripe_subscriptions(event_id) WHERE event_id IS NOT NULL;

-- Update period end in shops to include MisticPay expires_at
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS plan_expires_at TIMESTAMPTZ;

-- Grant permissions for reconciliation
GRANT SELECT, INSERT, UPDATE ON public.misticpay_transactions TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.stripe_subscriptions TO service_role;

-- Scheduled billing reconciliation (hourly)
-- Note: Requires pg_cron and vault.decrypted_secrets to be available.
SELECT cron.schedule(
  'billing-reconcile-job',
  '0 * * * *',
  $$
  SELECT net.http_post(
    url := 'https://www.dz23barber.com.br/api/public/hooks/billing-reconcile',
    headers := '{"Content-Type": "application/json", "x-cron-secret": "' || (SELECT value FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET' LIMIT 1) || '"}'
  );
  $$
);
