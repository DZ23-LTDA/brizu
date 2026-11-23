
-- Add payment_method to mp_subscriptions ('card' | 'pix' | null)
ALTER TABLE public.mp_subscriptions
  ADD COLUMN IF NOT EXISTS payment_method TEXT;

COMMENT ON COLUMN public.mp_subscriptions.payment_method IS
  '''card'' = renovação automática nativa do MP. ''pix'' = precisa do cron mp-pix-renewals.';

-- Idempotency for renewal charges: unique external_reference for non-rejected payments.
-- Pattern: renewal_<shop_id>_<YYYY-MM>. Partial unique index keeps it tight.
CREATE UNIQUE INDEX IF NOT EXISTS uq_mp_payments_renewal_ref
  ON public.mp_payments (external_reference)
  WHERE external_reference LIKE 'renewal_%' AND status IN ('approved','pending','in_process','authorized');

-- Index para o cron buscar próximas renovações PIX rapidamente.
CREATE INDEX IF NOT EXISTS idx_mp_subs_pix_next_payment
  ON public.mp_subscriptions (next_payment_date)
  WHERE payment_method = 'pix' AND status = 'authorized';
